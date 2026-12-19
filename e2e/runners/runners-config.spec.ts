// The runners config file at server start: a missing file is created, a must-have fault stops the server before it listens, an optional fault is a warning. Each case starts its own server on MAIN_PORT + 1900.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, tmp } from '../helpers.ts';
import { testRunnersConfig } from '../runners-config-file.ts';

const PORT = MAIN_PORT + 1900, URL = `http://127.0.0.1:${PORT}`;
const GOOD = (data: string) => testRunnersConfig(join(data, 'sources'));
test.describe.configure({ mode: 'serial' });

let server: ChildProcess | undefined, err = '';
function start(data: string, file?: string) {
  if (file !== undefined) { mkdirSync(join(data, 'jarvis'), { recursive: true }); writeFileSync(join(data, 'jarvis', 'runners.json'), file); }
  err = '';
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: join(data, 'cfg'), JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_HEALTH_PROBE: '0' }, stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderr!.on('data', (d) => { err += d; });
  return server;
}
const up = () => fetch(`${URL}/api/health`).then((r) => r.ok, () => false);
test.afterEach(async () => {
  if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; }
  server = undefined;
});

test('a missing runners.json is created from the example and the server starts', async () => {
  const data = tmp('rc-missing');
  start(data);
  await expect.poll(up, { timeout: 15_000 }).toBe(true);
  const file = join(data, 'jarvis', 'runners.json');
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1, enabled: true, limits: { maxProcesses: 4 } });
  expect(err).toContain(`runners config: created ${file} with defaults`);
});

for (const [what, patch, message] of [
  ['limits.maxProcesses 0', { limits: { maxProcesses: 0 } }, 'runners.json: limits.maxProcesses (process cap) is 0. Allowed: a whole number from 1 to 64. Jarvis does not start.'],
  ['enabled "yes"', { enabled: 'yes' }, 'runners.json: enabled (runners on) is "yes". Allowed: true or false. Jarvis does not start.'],
  ['no paths.sourcesDir', { paths: {} }, 'runners.json: paths.sourcesDir (runner sources folder) is missing. Allowed: an absolute path or a path starting with ~/. Jarvis does not start.'],
] as const) {
  test(`a must-have fault (${what}) ends the server with code 1 before it listens`, async () => {
    const data = tmp('rc-bad');
    const s = start(data, JSON.stringify({ ...GOOD(data), ...patch }));
    const [code] = await once(s, 'exit');
    expect(code).toBe(1);
    expect(err).toContain(message);
    expect(await up()).toBe(false);
  });
}

test('an optional fault is one warning and the default is used; an unknown key is named; the server answers', async () => {
  const data = tmp('rc-optional');
  const cfg = { ...GOOD(data), defaults: { pollS: 'fast' }, colour: 'red' };
  start(data, JSON.stringify(cfg));
  await expect.poll(up, { timeout: 15_000 }).toBe(true);
  const warned = err.split('\n').filter((l) => l.includes('runners.json:'));
  expect(warned.filter((l) => l.includes('defaults.pollS (default runner tick) is "fast"') && l.endsWith('Using the default 60.'))).toHaveLength(1);
  expect(warned.filter((l) => l.includes('"colour" is not a known setting'))).toHaveLength(1);
  expect(existsSync(join(data, 'jarvis', 'runners.json'))).toBe(true);
});
