// The model re-lift (a squads file edit): a role, logist or arbiter whose model id changes stops its
// running sessions the way a stop_agent does (worktree and entry stay, the turn is interrupted), drops
// the saved session id, and rewrites the entry model, so the next send starts a fresh session on the new
// model; the arbiter is told in its next message. Runs on a server of its own whose data dir carries the
// squads file, like logists.spec.ts; serial because every test edits the one shared squad, a different
// field each, and a model edit must not race another test's read of the squad.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 1010}`;
const data = tmp('relift');
// Roles searcher haiku / coder sonnet / reviewer opus, the gitops logist on haiku; the boot seed fills the
// login catalog from the file, so all ids stay servable whatever an edit moves where.
writeSquadsFile(data, { squads: [testSquad({ logists: [{ id: 'gitops', description: 'the git-ops logist', model: 'haiku' }] })] });

let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 1010), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });
test.describe.configure({ mode: 'serial' });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const say = (page: any, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
const newWs = async (page: any, name: string) => (await post(page, '/api/workspaces', { name })).json().then((r: any) => r.id) as Promise<string>;
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const agentOf = (ws: string, id: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.id === id)?.agent;
const spawnedByName = (ws: string, name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
const lastStatus = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const sessionIds = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.sessionId);
const spawnCount = (ws: string, id: string) => events(ws).filter((e) => e.type === 'spawned' && e.agent.id === id).length;
const send = (page: any, ws: string, id: string, message: string) => post(page, '/api/send', { ws, id, text: message });
const spawnByArbiter = (page: any, ws: string, name: string, task: string, role: string) =>
  say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task, role })}`, 'result');

// Replaces the one squad through the update route, with the role, logist or arbiter model moved.
async function editSquad(page: any, edit: (s: any) => void) {
  const store = await (await page.request.get('/api/squads')).json();
  const squad = store.squads[0];
  edit(squad);
  const r = await post(page, '/api/squads/update', squad);
  expect(r.status()).toBe(200);
  return r.json();
}

test('a role model change re-lifts its running sessions; the next send starts a fresh session on the new model, and the arbiter is told in its next message', async ({ page }) => {
  const ws = await newWs(page, uniq('relift'));
  await spawnByArbiter(page, ws, 'worker', 'write work.txt kept\nsay up', 'searcher');
  await expect.poll(() => spawnedByName(ws, 'worker')).toBeTruthy();
  const id = spawnedByName(ws, 'worker').id;
  await expect.poll(() => texts(ws, id)).toContain('up');
  await expect.poll(() => lastStatus(ws, id)).toBe('idle');
  expect(sessionIds(ws, id)).toHaveLength(1);
  const cwd = agentOf(ws, id).cwd;
  expect(existsSync(join(cwd, 'work.txt'))).toBe(true);
  // the edit moves the searcher role from haiku to sonnet
  await editSquad(page, (s) => { s.roles.find((r: any) => r.id === 'searcher').model = 'sonnet'; });
  await expect.poll(() => lastStatus(ws, id)).toBe('stopped'); // stopped the way a stop_agent stops
  expect(existsSync(join(cwd, 'work.txt'))).toBe(true); // the worktree and its files stay
  expect(agentOf(ws, id)).toBeTruthy(); // the entry stays
  expect(events(ws).some((e) => e.type === 'removed')).toBe(false);
  expect(events(ws).some((e) => e.type === 'config' && e.agentId === id && e.model === 'sonnet')).toBe(true); // the entry model was rewritten
  expect(events(ws).some((e) => e.type === 'session' && e.agentId === id && e.sessionId === undefined)).toBe(true); // no resume: the transcript is gone
  // the arbiter learns it in its next message, not by a wake of its own; the echo is that message, before
  // anything else talks to the arbiter (the worker's own report wake would spend the note)
  await say(page, ws, 'echo');
  await expect.poll(() => texts(ws, 'arbiter')).toContain('[model change]');
  expect(texts(ws, 'arbiter')).toContain(`${id} (the role searcher now runs sonnet, was haiku)`);
  // the next send starts a fresh session on the new model, in the same worktree
  await send(page, ws, id, 'option model\noption resume');
  await expect.poll(() => texts(ws, id)).toContain('model="sonnet"');
  expect(texts(ws, id)).toContain('resume=undefined');
  expect(sessionIds(ws, id)).toHaveLength(2);
  // a new spawn resolves the new model too
  await spawnByArbiter(page, ws, 'fresh', 'option model', 'searcher');
  await expect.poll(() => spawnedByName(ws, 'fresh')).toBeTruthy();
  await expect.poll(() => texts(ws, spawnedByName(ws, 'fresh').id)).toContain('model="sonnet"');
});

test('a stopped agent is only rewritten: no stop, but the next send runs the new model', async ({ page }) => {
  const ws = await newWs(page, uniq('relifts'));
  await spawnByArbiter(page, ws, 'parked', 'say up', 'coder'); // the coder role still runs sonnet here
  await expect.poll(() => spawnedByName(ws, 'parked')).toBeTruthy();
  const id = spawnedByName(ws, 'parked').id;
  await expect.poll(() => texts(ws, id)).toContain('up');
  await say(page, ws, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id })}`, 'result');
  await expect.poll(() => lastStatus(ws, id)).toBe('stopped');
  const statuses = () => events(ws).filter((e) => e.type === 'status' && e.agentId === id).length;
  const before = statuses();
  await editSquad(page, (s) => { s.roles.find((r: any) => r.id === 'coder').model = 'opus'; });
  expect(statuses()).toBe(before); // already stopped: the re-lift adds no stop
  expect(events(ws).some((e) => e.type === 'config' && e.agentId === id && e.model === 'opus')).toBe(true);
  expect(events(ws).some((e) => e.type === 'session' && e.agentId === id && e.sessionId === undefined)).toBe(true); // its saved resume id is dropped too
  await send(page, ws, id, 'option model');
  await expect.poll(() => texts(ws, id)).toContain('model="opus"');
});

test('a logist model change stops the live logist; the next send respawns the same entry and worktree on the new model', async ({ page }) => {
  const ws = await newWs(page, uniq('reliftl'));
  await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: 'gitops', message: 'say one' })}`, 'result');
  await expect.poll(() => texts(ws, 'gitops')).toContain('one');
  await expect.poll(() => lastStatus(ws, 'gitops')).toBe('idle');
  expect(sessionIds(ws, 'gitops')).toHaveLength(1);
  const cwd = agentOf(ws, 'gitops').cwd;
  await editSquad(page, (s) => { s.logists.find((g: any) => g.id === 'gitops').model = 'sonnet'; });
  await expect.poll(() => lastStatus(ws, 'gitops')).toBe('stopped');
  expect(events(ws).some((e) => e.type === 'config' && e.agentId === 'gitops' && e.model === 'sonnet')).toBe(true);
  expect(events(ws).some((e) => e.type === 'session' && e.agentId === 'gitops' && e.sessionId === undefined)).toBe(true);
  // the arbiter's next message names the logist and why (before the respawn send consumes it)
  await say(page, ws, 'echo');
  await expect.poll(() => texts(ws, 'arbiter')).toContain('[model change]');
  expect(texts(ws, 'arbiter')).toContain('gitops (the logist gitops now runs sonnet, was haiku)');
  // the respawn reuses the entry and the worktree, with a fresh session on the new model
  await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: 'gitops', message: 'option model' })}`, 'result');
  await expect.poll(() => texts(ws, 'gitops')).toContain('model="sonnet"');
  expect(sessionIds(ws, 'gitops')).toHaveLength(2);
  expect(spawnCount(ws, 'gitops')).toBe(1);
  expect(agentOf(ws, 'gitops').cwd).toBe(cwd);
});

test('an arbiter model change re-lifts the arbiter itself; its next message is the note on the fresh session', async ({ page }) => {
  const ws = await newWs(page, uniq('relifta'));
  await say(page, ws, 'say hi');
  await expect.poll(() => texts(ws, 'arbiter')).toContain('hi');
  expect(sessionIds(ws, 'arbiter')).toHaveLength(1);
  // the squad had no arbiter block: the implicit sonnet moves to opus
  await editSquad(page, (s) => { s.arbiter = { model: 'opus' }; });
  await expect.poll(() => lastStatus(ws, 'arbiter')).toBe('stopped');
  expect(events(ws).some((e) => e.type === 'session' && e.agentId === 'arbiter' && e.sessionId === undefined)).toBe(true);
  expect(sessionIds(ws, 'arbiter')).toHaveLength(1); // no new session yet: the next message starts it
  // the note rides the arbiter's own next message, which is also the first turn of the fresh session
  await say(page, ws, 'echo');
  await expect.poll(() => texts(ws, 'arbiter')).toContain("arbiter (the squad's arbiter model now runs opus, was sonnet)");
  expect(sessionIds(ws, 'arbiter')).toHaveLength(2);
  await say(page, ws, 'option model');
  await expect.poll(() => texts(ws, 'arbiter')).toContain('model="opus"');
});
