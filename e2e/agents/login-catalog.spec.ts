// The login model catalog enforced end to end (plan 3.3, the enforcement step): a role spawn, a logist start
// and a direct send whose model left the catalog are refused with the allowed ids, and a login entry without
// websearch withholds the SDK WebSearch tool of its sessions. Own server on port 2400 with its own data AND
// config homes: the tests hand-limit connections.json, which would pollute a shared worker's config home.
// The squad file is written before the boot, so the boot seed fills the catalog and validation passes; the
// refusals are the "model left the catalog" hand edits while the server runs (the store re-reads on call).
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

const PORT = MAIN_PORT + 2400;
const URL = `http://127.0.0.1:${PORT}`;
const data = tmp('logincat'), config = tmp('logincatc');
writeSquadsFile(data, { squads: [testSquad({ logists: [{ id: 'gitops', description: 'the git-ops logist', model: 'haiku' }] })] });

test.describe.configure({ mode: 'serial' }); // one server, one connections.json rewritten per test

let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

// Replaces connections.json under this spec's own config home: the whole login catalog becomes `models`
// (the seed filled it at boot; a test narrows it to force the refusals). Never the worker's shared config.
const writeCatalog = (models: object[]) => {
  mkdirSync(join(config, 'jarvis'), { recursive: true });
  writeFileSync(join(config, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [], login: { models } }, null, 2));
};
const entry = (id: string, over: object = {}) => ({ id, capabilities: { vision: true, websearch: true, ...over } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const say = (page: any, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
const newWs = async (page: any, name: string) => (await post(page, '/api/workspaces', { name })).json().then((r: any) => r.id) as Promise<string>;
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const spawned = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;

test('a spawn of a role whose model left the login catalog is refused with the allowed ids, and nothing is spawned', async ({ page }) => {
  const ws = await newWs(page, uniq('lcsp'));
  writeCatalog([entry('sonnet')]); // haiku, the searcher role's model, left the catalog
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'nope', task: 'say done', role: 'searcher' })}\nresult`); // result: the fake SDK echoes the tool error
  await expect.poll(() => texts(ws, 'arbiter')).toContain('model "haiku" which the Anthropic login does not serve. Allowed: one of the login model ids: sonnet.');
  expect(spawned(ws, 'nope')).toBeUndefined();
});

test('a direct send to an agent whose model left the catalog answers 400 with the same message', async ({ page }) => {
  const ws = await newWs(page, uniq('lcsd'));
  writeCatalog([entry('sonnet')]);
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'plain', task: 'say done' })}`);
  await expect.poll(() => spawned(ws, 'plain')).toBeTruthy(); // a role-less spawn: the arbiter model, sonnet
  writeCatalog([entry('haiku')]); // sonnet left: the spawned agent's model is gone
  const r = await post(page, '/api/send', { ws, id: spawned(ws, 'plain').id, text: 'say again' });
  expect(r.status()).toBe(400);
  expect(await r.text()).toContain('model "sonnet" which the Anthropic login does not serve. Allowed: one of the login model ids: haiku.');
});

test('a send to a logist whose model left the catalog is refused with the same message', async ({ page }) => {
  const ws = await newWs(page, uniq('lclg'));
  writeCatalog([entry('sonnet')]); // the gitops logist's haiku left the catalog
  await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: 'gitops', message: 'say hi' })}\nresult`);
  await expect.poll(() => texts(ws, 'arbiter')).toContain('model "haiku" which the Anthropic login does not serve. Allowed: one of the login model ids: sonnet.');
  expect(events(ws).some((e) => e.type === 'session' && e.agentId?.startsWith('gitops'))).toBe(false); // it never started
});

test('a login entry without websearch withholds the WebSearch tool of its sessions; with it the tool stays', async ({ page }) => {
  const ws = await newWs(page, uniq('lcweb'));
  writeCatalog([entry('sonnet', { websearch: false })]);
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'webless', task: 'option disallowedTools' })}`);
  await expect.poll(() => spawned(ws, 'webless')).toBeTruthy();
  await expect.poll(() => texts(ws, spawned(ws, 'webless').id)).toContain('"WebSearch"');
  writeCatalog([entry('sonnet')]); // websearch true: the same spawn echoes the tool set without it
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'webby', task: 'option disallowedTools' })}`);
  await expect.poll(() => spawned(ws, 'webby')).toBeTruthy();
  await expect.poll(() => texts(ws, spawned(ws, 'webby').id)).toContain('disallowedTools=');
  expect(texts(ws, spawned(ws, 'webby').id)).not.toContain('"WebSearch"');
});

// The login model swap (the Connections dialog, done here through its route): the catalog keeps the new id,
// every no-connection reference in the squads file is rewritten to it, the sessions running the old id
// re-lift (stop, fresh session, rewritten entry), and the arbiter is told in its next message.
test('a login model swap rewrites the squad references and re-lifts the running sessions on the old id', async ({ page }) => {
  writeCatalog([entry('haiku'), entry('sonnet'), entry('opus')]);
  const ws = await newWs(page, uniq('lcswap'));
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'swapme', task: 'say up', role: 'searcher' })}`, 'result');
  await expect.poll(() => spawned(ws, 'swapme')).toBeTruthy();
  const id = spawned(ws, 'swapme').id;
  await expect.poll(() => texts(ws, id)).toContain('up');
  const arbSessions = () => events(ws).filter((e) => e.type === 'session' && e.agentId === 'arbiter' && e.sessionId).length;
  const arbBefore = arbSessions(); // the spawn say started the arbiter's session; the swap does not touch sonnet, its implicit model
  const r = await post(page, '/api/connections/login/update', { models: [entry('sonnet'), entry('opus'), entry('haiku2')], swaps: [{ from: 'haiku', to: 'haiku2' }] });
  expect(r.status()).toBe(200);
  // the squads file: the searcher role and the gitops logist now name the new id
  const store = await (await page.request.get('/api/squads')).json();
  expect(store.squads[0].roles.find((x: any) => x.id === 'searcher').model).toBe('haiku2');
  expect(store.squads[0].logists.find((x: any) => x.id === 'gitops').model).toBe('haiku2');
  // the running session re-lifted: stopped, resume id dropped, entry model rewritten
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status).toBe('stopped');
  expect(events(ws).some((e) => e.type === 'session' && e.agentId === id && e.sessionId === undefined)).toBe(true);
  expect(events(ws).some((e) => e.type === 'config' && e.agentId === id && e.model === 'haiku2')).toBe(true);
  expect(events(ws).some((e) => e.type === 'removed')).toBe(false);
  // the note rides the arbiter's very next message, so this echo comes before anything else talks to it
  await say(page, ws, 'echo');
  await expect.poll(() => texts(ws, 'arbiter')).toContain(`[model change] ${id} (the login model haiku is now haiku2)`);
  expect(arbSessions()).toBe(arbBefore); // the arbiter kept its session: sonnet stayed in the catalog
  // the next send starts a fresh session on the new model
  await post(page, '/api/send', { ws, id, text: 'option model\noption resume' });
  await expect.poll(() => texts(ws, id)).toContain('model="haiku2"');
  expect(texts(ws, id)).toContain('resume=undefined');
  // a new spawn of the role resolves the new id too
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'swapped', task: 'option model', role: 'searcher' })}`, 'result');
  await expect.poll(() => spawned(ws, 'swapped')).toBeTruthy();
  await expect.poll(() => texts(ws, spawned(ws, 'swapped').id)).toContain('model="haiku2"');
});
