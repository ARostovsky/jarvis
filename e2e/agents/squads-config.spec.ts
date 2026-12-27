import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

test('a contextPrompts key naming a missing connection stops the boot with the plain message', async () => {
  const { data, config } = homes();
  writeSquadsFile(data, { contextPrompts: { nope: 'Be terse.' } });
  const s = boot(data, config);
  expect(await s.exit).toBe(1);
  expect(s.stderr()).toContain('contextPrompts.nope (context prompt) names "nope" which is not in connections.json');
  expect(s.stderr()).toMatch(/Jarvis does not start\./);
});

// The reserved @login key is one of the valid contextPrompts ids; a malformed prompt under it warns like
// one on a stored connection (a warning never stops the boot) and the tolerant read drops the value.
test('a malformed context prompt under the reserved @login id only warns: the server boots and the store drops it', async () => {
  const { data, config } = homes();
  writeSquadsFile(data, { contextPrompts: { '@login': 5 } });
  const s = boot(data, config);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true); // no boot crash
  expect(s.stderr()).toContain('contextPrompts.@login (context prompt) is 5');
  expect(s.stderr()).toContain('Ignoring it');
  expect(s.stderr()).not.toContain('Jarvis does not start.');
  const store = await (await fetch(`${URL}/api/squads`)).json();
  expect(store.contextPrompts).toBeUndefined(); // the malformed value drops away: the live store is clean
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

// The squad flag: the squads a session started under are read at session start only, so a squads.json edit made
// while the server runs (dialog or disk) is told to the arbiter of every affected workspace and to live leads on
// their next message. Same server shape as the boot tests: own port, own homes, fake SDK.
const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const eventsOf = (data: string, ws: string): any[] =>
  (existsSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl')) ? readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)) : []);
const textsOf = (data: string, ws: string, agentId: string) => eventsOf(data, ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const lastStatus = (data: string, ws: string, agentId: string) => eventsOf(data, ws).filter((e) => e.type === 'status' && e.agentId === agentId).at(-1)?.status;
const newWorkspace = async (name: string, squadId?: string) => (await post('/api/workspaces', squadId ? { name, squadId } : { name })).json();
// The default squad with one role description changed: what a Squads dialog save or a disk edit leaves behind.
const editedSquad = () => testSquad({ roles: [
  { id: 'searcher', description: 'mechanical lookups, now edited', model: 'haiku', effort: 'low', base: 'searcher' },
  { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder' },
  { id: 'reviewer', description: 'reviews code', model: 'opus', effort: 'high', base: 'reviewer' },
] });

test('a squads.json edit flags the arbiter of every affected workspace on its next message, and only those', async () => {
  const { data, config } = homes();
  writeSquadsFile(data, { squads: [testSquad(), testSquad({ id: 'other', name: 'Other' })] });
  boot(data, config);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const wa = (await newWorkspace('flag-a')).id, wb = (await newWorkspace('flag-b', 'other')).id;
  await post('/api/say', { ws: wa, text: 'say one' }); // the first message sets the baseline: no flag
  await expect.poll(() => textsOf(data, wa, 'arbiter')).toContain('one');
  await post('/api/say', { ws: wb, text: 'say one' });
  await expect.poll(() => textsOf(data, wb, 'arbiter')).toContain('one');
  writeSquadsFile(data, { squads: [editedSquad(), testSquad({ id: 'other', name: 'Other' })] }); // only the default squad changed
  await post('/api/say', { ws: wa, text: 'echo' });
  await expect.poll(() => textsOf(data, wa, 'arbiter')).toContain('[squad]');
  expect(textsOf(data, wa, 'arbiter')).toContain('squads.json'); // the flag names the file to reread
  await post('/api/say', { ws: wb, text: 'echo' }); // the other squad did not change: no flag
  await expect.poll(() => textsOf(data, wb, 'arbiter')).toContain('echo');
  expect(textsOf(data, wb, 'arbiter')).not.toContain('[squad]');
  await post('/api/say', { ws: wa, text: 'echo two' }); // nothing changed since: no second flag
  await expect.poll(() => textsOf(data, wa, 'arbiter')).toContain('echo two');
  expect(textsOf(data, wa, 'arbiter').split('[squad]').length).toBe(2); // the one flag from the edit, no more
});

test('a live lead gets the same squad flag, also while its turn runs', async () => {
  const { data, config } = homes();
  writeSquadsFile(data);
  boot(data, config);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const ws = (await newWorkspace('flag-lead')).id;
  await post('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'the-lead', task: 'hold the line', lead: true })}` });
  const lead = () => eventsOf(data, ws).find((e) => e.type === 'spawned' && e.agent.name === 'the-lead')?.agent.id as string;
  await expect.poll(() => lead()).toBeTruthy();
  await post('/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: lead(), message: 'say base' })}` });
  await expect.poll(() => textsOf(data, ws, lead())).toContain('base'); // the spawn and this send set the baseline
  await post('/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: lead(), message: 'sleep 2500' })}` });
  await expect.poll(() => lastStatus(data, ws, lead())).toBe('running');
  writeSquadsFile(data, { squads: [editedSquad()] }); // the edit lands while the lead's turn runs
  await post('/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: lead(), message: 'echo' })}` }); // queued behind the running turn
  await expect.poll(() => textsOf(data, ws, lead()), { timeout: 15_000 }).toContain('[squad]');
  expect(textsOf(data, ws, lead())).toContain('squads.json');
  expect(textsOf(data, ws, lead()).split('[squad]').length).toBe(2); // the echo text holds the flag once, no second one
});

// The tool-schema half of the squad flag: a Squads dialog save (POST /api/squads/update, the same route the
// dialog's SAVE sends) pushes the fresh spawn_agent into the live arbiter session, so the same session's next
// tools/list carries the new role and its spawn goes through, no server restart.
const spawnToolListing = (data: string, ws: string) => {
  const t = eventsOf(data, ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string).filter((x) => x.startsWith('[{"name"')).at(-1);
  return t ? (JSON.parse(t) as any[]).find((x) => x.name === 'spawn_agent') : undefined;
};

test('a Squads dialog save pushes the fresh spawn tool into the live arbiter session', async () => {
  const { data, config } = homes();
  writeSquadsFile(data);
  boot(data, config);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const ws = (await newWorkspace('dialog-push')).id;
  await post('/api/say', { ws, text: 'tools jarvis' });
  await expect.poll(() => spawnToolListing(data, ws)).toBeTruthy();
  expect(spawnToolListing(data, ws)!.inputSchema.properties.role.enum).not.toContain('seeker');
  const store = await (await fetch(`${URL}/api/squads`)).json();
  const squad = store.squads.find((q: any) => q.id === store.defaultSquadId);
  const saved = await post('/api/squads/update', { ...squad, roles: [...squad.roles, { id: 'seeker', description: 'finds what others miss', model: 'haiku', effort: 'low' }] });
  expect(saved.ok).toBe(true); // the store write itself succeeded
  await post('/api/say', { ws, text: 'tools jarvis' });
  await expect.poll(() => spawnToolListing(data, ws)?.inputSchema?.properties?.role?.enum).toContain('seeker');
  expect(spawnToolListing(data, ws)!.description).toContain('seeker');
  await post('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fresh-eyes', role: 'seeker', task: 'say done' })}` });
  await expect.poll(() => eventsOf(data, ws).find((e) => e.type === 'spawned' && e.agent.name === 'fresh-eyes')?.agent.role).toBe('seeker');
});

// The per-connection context prompt (store-level contextPrompts, one text per connection id): the server appends
// it to the system prompt of every role session on that connection, as its own block after the step prompt; the
// arbiter never gets it, and the agent's stored stepPrompt stays without it (the pipeline's parked-agent
// comparison reads that field). Same server shape as the flag tests: own port, own homes, fake SDK.
test('a contextPrompts text ends the system prompt of a role session on that connection; the arbiter and the stored stepPrompt never see it', async () => {
// The tool-schema half of the squad flag: a Squads dialog save (POST /api/squads/update, the same route the
// dialog's SAVE sends) pushes the fresh spawn_agent into the live arbiter session, so the same session's next
// tools/list carries the new role and its spawn goes through, no server restart.
const spawnToolListing = (data: string, ws: string) => {
  const t = eventsOf(data, ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string).filter((x) => x.startsWith('[{"name"')).at(-1);
  return t ? (JSON.parse(t) as any[]).find((x) => x.name === 'spawn_agent') : undefined;
};

test('a Squads dialog save pushes the fresh spawn tool into the live arbiter session', async () => {
  const { data, config } = homes();
  writeSquadsFile(data);
  boot(data, config);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const ws = (await newWorkspace('dialog-push')).id;
  await post('/api/say', { ws, text: 'tools jarvis' });
  await expect.poll(() => spawnToolListing(data, ws)).toBeTruthy();
  expect(spawnToolListing(data, ws)!.inputSchema.properties.role.enum).not.toContain('seeker');
  const store = await (await fetch(`${URL}/api/squads`)).json();
  const squad = store.squads.find((q: any) => q.id === store.defaultSquadId);
  const saved = await post('/api/squads/update', { ...squad, roles: [...squad.roles, { id: 'seeker', description: 'finds what others miss', model: 'haiku', effort: 'low' }] });
  expect(saved.ok).toBe(true); // the store write itself succeeded
  await post('/api/say', { ws, text: 'tools jarvis' });
  await expect.poll(() => spawnToolListing(data, ws)?.inputSchema?.properties?.role?.enum).toContain('seeker');
  expect(spawnToolListing(data, ws)!.description).toContain('seeker');
  await post('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fresh-eyes', role: 'seeker', task: 'say done' })}` });
  await expect.poll(() => eventsOf(data, ws).find((e) => e.type === 'spawned' && e.agent.name === 'fresh-eyes')?.agent.role).toBe('seeker');
});

// The per-connection context prompt (store-level contextPrompts, one text per connection id, the reserved
// "@login" for the built-in login): the server appends it to the system prompt of every role session on that
// connection, as its own block after the step prompt; the arbiter never gets it, and the agent's stored
// stepPrompt stays without it (the pipeline's parked-agent comparison reads that field). Same server shape
// as the flag tests: own port, own homes, fake SDK.
test('a contextPrompts text ends the system prompt of a role session on that connection; a no-connection role reads the reserved @login key; the arbiter and the stored stepPrompt never see it', async () => {
  const { data, config } = homes();
  const CTX = 'CONTEXT LINE: tee outputs to files and grep them.';
  const LOGIN_CTX = 'LOGIN LINE: plain hyphens only.';
  writeConnections(config, [{ id: 'gw', name: 'Gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [{ id: 'm', capabilities: { vision: false } }] }]);
  writeSquadsFile(data, { contextPrompts: { gw: CTX, '@login': LOGIN_CTX }, squads: [testSquad({ roles: [
    { id: 'coder', description: 'writes code', model: 'm', connection: 'gw', base: 'coder' },
    { id: 'seeker', description: 'finds things', model: 'haiku', base: 'searcher' },
  ] })] });
  boot(data, config);
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const ws = (await newWorkspace('ctxprompt')).id;
  const appends = (id: string) => eventsOf(data, ws).filter((e) => e.type === 'text' && e.agentId === id && /^systemPrompt=/.test(e.text)).map((e) => JSON.parse((e.text as string).slice('systemPrompt='.length)).append);
  // The arbiter script asks for its own systemPrompt too, so the test sees both sides of the never-the-arbiter rule.
  await post('/api/say', { ws, text: `option systemPrompt\ntool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'ctx-role', task: 'option systemPrompt\nsay role done', role: 'coder' })}` });
  const role = () => eventsOf(data, ws).find((e) => e.type === 'spawned' && e.agent.name === 'ctx-role')?.agent;
  await expect.poll(role).toBeTruthy();
  await expect.poll(() => appends(role()!.id).length).toBe(1);
  expect(appends(role()!.id)[0].endsWith(`\n\n${CTX}`)).toBe(true); // its own block at the end, after the role's step prompt
  expect(appends(role()!.id)[0]).not.toContain(LOGIN_CTX); // the gateway role never sees the login text
  expect(role()!.stepPrompt ?? '').not.toContain(CTX); // the stored step prompt is the base hint alone
  // a role under no connection runs on the built-in login: the reserved @login key lands the same way
  await post('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'login-role', task: 'option systemPrompt\nsay done', role: 'seeker' })}` });
  const loginRole = () => eventsOf(data, ws).find((e) => e.type === 'spawned' && e.agent.name === 'login-role')?.agent;
  await expect.poll(loginRole).toBeTruthy();
  await expect.poll(() => appends(loginRole()!.id).length).toBe(1);
  expect(appends(loginRole()!.id)[0].endsWith(`\n\n${LOGIN_CTX}`)).toBe(true); // the @login key, its own block at the end
  expect(appends(loginRole()!.id)[0]).not.toContain(CTX); // never the gateway text
  await expect.poll(() => appends('arbiter').length).toBe(1);
  expect(appends('arbiter')[0]).not.toContain(CTX); // the arbiter runs on the login: it never gets the gateway text
  expect(appends('arbiter')[0]).not.toContain(LOGIN_CTX); // nor the login's own text: never the arbiter
});
