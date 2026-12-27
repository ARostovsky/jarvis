// The spawn tool's role enum and role list are read at session start only, so a squads edit while the session
// lives must push the fresh list into the live session's in-process MCP server. Two paths: the [squad] note
// refreshes the session on its next message (the hand-edit path), and the squads-write sweep (refreshSquadTools,
// what the routes call after a Squads dialog save) pushes with no message in between, so a later tools/list of
// the same live session carries the new role with no server restart.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-squadtool-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-squadtool-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

// The login catalog the roles name; no stored connection, so every session runs on the fake SDK's login.
mkdirSync(join(process.env.XDG_CONFIG_HOME, 'jarvis'), { recursive: true });
writeFileSync(join(process.env.XDG_CONFIG_HOME, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, login: { models: ['haiku', 'sonnet', 'opus'].map((id) => ({ id, capabilities: { vision: false, websearch: true } })) } }));

const roles = (extra: object[] = []) => [
  { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
  { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder' },
  ...extra,
];
const SEEKER = { id: 'seeker', description: 'finds what others miss', model: 'haiku', effort: 'low' };
const PROBE = { id: 'probe', description: 'pokes at things', model: 'sonnet', effort: 'low' };
writeSquadsFile(data, { squads: [testSquad({ roles: roles() })] });

const { addWorkspace, refreshSquadTools } = await import('../../src/agents/agents.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); // a torn tail line is skipped
};
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text as string);
// The spawn_agent definition of the latest `tools jarvis` listing of a session.
const spawnTool = (ws: string, id: string) =>
  texts(ws, id).filter((t) => t.startsWith('[{"name"')).map((t) => JSON.parse(t) as any[]).at(-1)?.find((t) => t.name === 'spawn_agent');
const roleEnum = (ws: string, id: string): string[] | undefined => spawnTool(ws, id)?.inputSchema?.properties?.role?.enum;
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const wsOf = (name: string) => addWorkspace(name, undefined, {}, undefined, undefined, undefined, undefined, 'default');
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);

test('a squads.json hand edit refreshes the spawn tool of the live arbiter session on its next message', async () => {
  const w = wsOf('tool refresh by note');
  tell(w, 'tools jarvis');
  await wait(() => !!spawnTool(w.meta.id, 'arbiter'), 'the first listing arrived');
  assert.ok(!roleEnum(w.meta.id, 'arbiter')!.includes('seeker'), 'the session started under the pre-edit squad');
  assert.ok(!spawnTool(w.meta.id, 'arbiter')!.description.includes('seeker'));
  writeSquadsFile(data, { squads: [testSquad({ roles: roles([SEEKER]) })] });
  tell(w, 'tools jarvis'); // deliver() sees the squad change: the [squad] note rides this message, the tool refresh with it
  await wait(() => roleEnum(w.meta.id, 'arbiter')?.includes('seeker') ?? false, 'the re-list carries the new role');
  assert.ok(spawnTool(w.meta.id, 'arbiter')!.description.includes('seeker'), 'the role list of the description carries it too');
  tell(w, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'eyes', role: 'seeker', task: 'say done' })}`);
  await wait(() => events(w.meta.id).some((e) => e.type === 'spawned' && e.agent.name === 'eyes'), 'the spawn of the new role went through');
  assert.equal(events(w.meta.id).find((e) => e.type === 'spawned' && e.agent.name === 'eyes')?.agent.role, 'seeker');
});

test('the squads-write sweep pushes the fresh spawn tool with no message in between', async () => {
  const w = wsOf('tool push by sweep');
  tell(w, 'tools jarvis');
  await wait(() => !!spawnTool(w.meta.id, 'arbiter'), 'the baseline listing arrived'); // also sets the session's squad baseline
  tell(w, 'later 2500 tools jarvis'); // the wake turn runs its script without a message through deliver(), so no note refresh can carry it
  writeSquadsFile(data, { squads: [testSquad({ roles: roles([SEEKER, PROBE]) })] });
  refreshSquadTools(); // what every squads-write route calls right after the store write
  await wait(() => roleEnum(w.meta.id, 'arbiter')?.includes('probe') ?? false, 'the wake turn re-listed the pushed tool');
  assert.ok(spawnTool(w.meta.id, 'arbiter')!.description.includes('probe'));
});

// The fake sessions keep the process alive: end it once the tests are out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
