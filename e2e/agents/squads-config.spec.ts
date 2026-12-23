import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, tmp } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

// Boot validation of connections.json and squads.json (plan 3.1, the server-wiring accept): a must-have fault in
// either file stops the process with the plain message before it listens, a warning-only fault boots. Every test
// boots its own server on port 1009 of the worker with its own throwaway homes; a fatal boot never binds the port.
const PORT = MAIN_PORT + 1009;
const URL = `http://127.0.0.1:${PORT}`;
test.use({ baseURL: URL });

let proc: ChildProcess | undefined;
test.afterEach(async () => { if (proc && proc.exitCode === null) { const end = new Promise((r) => proc!.on('exit', r)); proc.kill(); await end; } proc = undefined; });

// Boots a server and returns its exit code (null when it keeps running) and its collected stderr.
function boot(data: string, config: string) {
  proc = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr!.on('data', (c) => (stderr += c));
  return { exit: new Promise<number | null>((r) => proc!.on('exit', (code) => r(code))), stderr: () => stderr };
}

const homes = () => {
  const data = tmp('sqcfg'), config = tmp('sqcfgc');
  writeServerConfigs(data); // a fresh data dir would otherwise create the runner and collector configs from templates that point at the real home
  mkdirSync(join(config, 'jarvis'), { recursive: true });
  return { data, config };
};
const writeConnections = (config: string, connections: object[], extra: object = {}) =>
  writeFileSync(join(config, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections, ...extra }, null, 2));

test('a must-have fault in connections.json stops the boot with the plain message', async () => {
  const { data, config } = homes();
  writeConnections(config, [{ id: 'broken', name: 'Broken', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [{ id: 'm', capabilities: { vision: false }, reset: { softPercent: 80, hardPercent: 75 } }] }]);
  const s = boot(data, config);
  expect(await s.exit).toBe(1);
  expect(s.stderr()).toMatch(/softPercent 80 and hardPercent 75/);
  expect(s.stderr()).toContain('Allowed: a soft percent lower than the hard percent');
  expect(s.stderr()).toMatch(/Jarvis does not start\./);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false)).toBe(false); // it never listened
});

test('a must-have fault in squads.json stops the boot with the plain message', async () => {
  const { data, config } = homes();
  writeSquadsFile(data, { squads: [testSquad({ roles: [{ id: 'searcher', description: 'finds things', model: 'haiku', effort: 'low', connection: 'nope', base: 'searcher' }] })] });
  const s = boot(data, config);
  expect(await s.exit).toBe(1);
  expect(s.stderr()).toContain('names "nope" which is not in connections.json. Allowed: the id of a connection in connections.json');
  expect(s.stderr()).toMatch(/Jarvis does not start\./);
});

test('a squads role naming a model the login catalog does not list stops the boot with the plain message', async () => {
  const { data, config } = homes();
  writeConnections(config, [], { login: { models: [{ id: 'sonnet', capabilities: { vision: true, websearch: true } }] } }); // no seed: the record is not empty
  writeSquadsFile(data, { squads: [testSquad({ roles: [{ id: 'searcher', description: 'finds things', model: 'alien', effort: 'low', base: 'searcher' }] })] });
  const s = boot(data, config);
  expect(await s.exit).toBe(1);
  expect(s.stderr()).toContain('is "alien" which the Anthropic login does not serve');
  expect(s.stderr()).toContain('Allowed: one of the login model ids: sonnet');
  expect(s.stderr()).toMatch(/Jarvis does not start\./);
});

test('an unparseable squads.json stops the boot with the plain message', async () => {
  const { data, config } = homes();
  writeFileSync(join(data, 'jarvis', 'squads.json'), '{oops');
  const s = boot(data, config);
  expect(await s.exit).toBe(1);
  expect(s.stderr()).toContain('squads.json');
  expect(s.stderr()).toContain('not valid JSON');
});

test('a warning-only fault boots, the missing squads.json is created from the example, and the login catalog is seeded', async () => {
  const { data, config } = homes();
  writeConnections(config, [], { unknownSetting: true });
  const s = boot(data, config);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true); // a warning never stops the boot
  expect(s.stderr()).toContain('"unknownSetting" is not a known setting. Remove it or check the spelling.');
  expect(s.stderr()).toContain('squads config: created squads.json from the example squad');
  expect(s.stderr()).toContain('connections: seeded the Anthropic login catalog (haiku, sonnet, opus)');
  expect(existsSync(join(data, 'jarvis', 'squads.json'))).toBe(true);
  const store = await (await fetch(`${URL}/api/squads`)).json();
  expect(store.squads.length).toBeGreaterThan(0);
  expect(store.defaultSquadId).toBeTruthy();
  // the seed adopted the example squad's login models into the login record
  const api = await (await fetch(`${URL}/api/connections`)).json();
  expect(api.login.models.map((m: any) => m.id).sort()).toEqual(['haiku', 'opus', 'sonnet']);
  expect(api.login.models.every((m: any) => m.capabilities.vision && m.capabilities.websearch)).toBe(true);
});
