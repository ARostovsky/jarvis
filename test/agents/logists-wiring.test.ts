// Logists wiring (plan 3.5, T8): a send to a logist id spawns it once and reuses it, the idle TTL stops the
// session and a later send respawns with a fresh SDK session id over the same entry and worktree, the live
// cap refuses with the plain message (reuse before cap), a server-scope logist is one session across the
// squad's workspaces, any of them may stop it and each send's report goes to the sending workspace's arbiter,
// logist sessions carry exactly their declared MCP servers
// (a plain session none), alwaysOn logists spawn on their first send and are never idle-stopped, and health outcomes are keyed
// by the connection the session went through. The registry is reconciled when its owner goes away: archiving
// a workspace, switching its squad or dropping the logist from the squads file releases its entries (cap
// slots free, byAgent stays truthful), two workspaces keep their own live entries for the same
// workspace-scope logist, and a logist agent cannot be deleted out from under a live entry.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testSquad, writeSquadsFile } from '../../e2e/write-squads-file.ts';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-logists-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-logists-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

const PW = { command: 'npx', args: ['-y', '@playwright/mcp'] };
const logist = (id: string, over: Record<string, unknown> = {}) => ({ id, description: `the ${id} logist`, model: 'haiku', ...over });
// The squads of the whole file, one const so the prune test can rewrite the store without the t8 logist.
const SQUADS = [
  testSquad({ id: 't1', logists: [logist('browser', { scope: 'server', tools: ['playwright'] })] }),
  testSquad({ id: 't2', logists: [logist('gitops', { scope: 'workspace' })] }),
  testSquad({ id: 't3', logists: [logist('a'), logist('b', { scope: 'workspace' }), logist('c', { scope: 'workspace' })] }),
  testSquad({ id: 't4', logists: [logist('shared', { scope: 'server' }), logist('own', { scope: 'workspace' })] }),
  testSquad({ id: 't5', logists: [logist('keeper', { scope: 'workspace', alwaysOn: true })] }),
  testSquad({ id: 't6', logists: [logist('probe', { scope: 'workspace', connection: 'c1' })] }),
  testSquad({ id: 't7', logists: [logist('keeper', { scope: 'workspace' })] }), // same logist id as t5, not alwaysOn
  testSquad({ id: 't8', logists: [logist('switched', { scope: 'workspace' })] }),
  testSquad({ id: 't9', logists: [logist('sage', { scope: 'workspace', mode: 'fresh' })] }),
  testSquad({ id: 't10', logists: [logist('relay', { scope: 'server' })] }),
  testSquad({ id: 't11', logists: [logist('folda', { scope: 'server' }), logist('foldb', { scope: 'server' })] }),
  testSquad({ id: 't12', logists: [logist('stopper', { scope: 'server' })] }),
];
// logistIdleTtlMinutes: 1 comes with testSquadsConfig; maxLiveLogists 2 is the cap under test.
writeSquadsFile(data, { mcpServers: { playwright: PW }, maxLiveLogists: 2, squads: SQUADS });
// A connection the t6 logist runs through, so the health outcome lands on its key.
mkdirSync(join(process.env.XDG_CONFIG_HOME!, 'jarvis'), { recursive: true });
writeFileSync(join(process.env.XDG_CONFIG_HOME!, 'jarvis', 'connections.json'), JSON.stringify({
  version: 1, connections: [{ id: 'c1', name: 'C1', baseUrl: 'http://127.0.0.1:9', apiKey: 'k', harness: 'claude-code', models: [{ id: 'haiku', capabilities: { vision: false } }] }],
}));

const { addWorkspace, archiveWorkspace, pruneLogists, logists, logistClock, logistMcp } = await import('../../src/agents/agents.ts');
const { resolveSquad } = await import('../../src/agents/squads.ts');
const health = await import('../../src/server/health.ts');

const events = (ws: string): any[] => {
  const file = join(data, 'jarvis', 'workspaces', ws, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); // a torn tail line is skipped
};
const texts = (ws: string, id: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text);
const sessionIds = (ws: string, id: string) => events(ws).filter((e) => e.type === 'session' && e.agentId === id && e.sessionId).map((e) => e.sessionId);
const spawnCount = (ws: string, id: string) => events(ws).filter((e) => e.type === 'spawned' && e.agent.id === id).length;
const agentOf = (ws: string, id: string) => events(ws).flatMap((e) => e.type === 'spawned' && e.agent.id === id ? [e.agent] : [])[0];
const status = (ws: string, id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
const wait = async (what: () => boolean, why: string) => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(what(), `never became true: ${why}`);
};
const plainAgent = (ws: string) => events(ws).flatMap((e) => e.type === 'spawned' && /^plain-/.test(e.agent.id) ? [e.agent.id] : []).at(0);
const ws9 = (squad: string, n: string) => addWorkspace(n, undefined, {}, undefined, undefined, undefined, undefined, squad);
const tell = (w: { tellArbiter: (t: string) => void }, script: string) => w.tellArbiter(script);
const stopLogist = (squad: string, id: string, wsId: string) => {
  const g = resolveSquad(squad)?.logists?.find((x) => x.id === id);
  if (g) logists.requestStop(squad, g, wsId);
};

test('a send to a logist id spawns it once, the second send reuses the session; list_agents marks it; its session carries exactly the declared MCP servers', async () => {
  const w = ws9('t1', 'logists one');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"browser","message":"say hi one"}');
  await wait(() => texts(w.meta.id, 'browser').includes('hi one'), 'the logist said hi one');
  await wait(() => sessionIds(w.meta.id, 'browser').length === 1, 'one session id logged');
  assert.equal(spawnCount(w.meta.id, 'browser'), 1);
  // Exactly the declared servers from the catalog; a plain session (the arbiter) carries none.
  assert.deepEqual(logistMcp('browser'), { playwright: PW });
  assert.deepEqual(logistMcp('arbiter'), {});
  const sessionsBefore = sessionIds(w.meta.id, 'browser').length;
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"browser","message":"say hi two"}');
  await wait(() => texts(w.meta.id, 'browser').includes('hi two'), 'the logist said hi two');
  assert.equal(sessionIds(w.meta.id, 'browser').length, sessionsBefore); // reuse: no new SDK session
  assert.equal(spawnCount(w.meta.id, 'browser'), 1);
  // list_agents marks the logist row.
  tell(w, 'tool mcp__jarvis__list_agents {}\nresult');
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t.split('\n').some((l: string) => l.startsWith('browser ') && l.includes('(logist)'))), 'list_agents marked the logist');
  // At the session level: the logist's allowedTools carry the declared server, a plain agent's carry none.
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"browser","message":"option allowedTools"}');
  await wait(() => texts(w.meta.id, 'browser').some((t) => t.includes('allowedTools=[') && t.includes('"mcp__playwright"')), 'the logist session allows its declared server');
  tell(w, 'tool mcp__jarvis__spawn_agent {"name":"plain","task":"option allowedTools"}');
  const plain = await (async () => { for (let i = 0; i < 200; i++) { const id = plainAgent(w.meta.id); if (id) return id; await new Promise((r) => setTimeout(r, 50)); } assert.fail('the plain agent never spawned'); })();
  await wait(() => texts(w.meta.id, plain).some((t) => t.includes('allowedTools=[')), 'the plain agent dumped its allowedTools');
  assert.ok(!texts(w.meta.id, plain).some((t) => t.includes('mcp__playwright')), 'a plain agent session carries no extra MCP server');
  stopLogist('t1', 'browser', w.meta.id);
});

test('the idle TTL stops the session; a later send respawns: a fresh SDK session id over the same entry and worktree', async () => {
  let now = Date.now();
  logistClock.now = () => now;
  const w = ws9('t2', 'logists ttl');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say first"}');
  await wait(() => texts(w.meta.id, 'gitops').includes('first'), 'the logist said first');
  await wait(() => (status(w.meta.id, 'gitops') ?? 'idle') === 'idle', 'the turn ended');
  const first = sessionIds(w.meta.id, 'gitops');
  assert.equal(first.length, 1);
  const cwd = agentOf(w.meta.id, 'gitops').cwd;
  assert.ok(existsSync(cwd), 'the worktree exists');
  now += 61_000; // past the 1-minute TTL of the test squads file
  const stopped = logists.sweep();
  assert.deepEqual(stopped.map((e) => e.logistId), ['gitops']);
  await wait(() => status(w.meta.id, 'gitops') === 'stopped', 'the stopped logist shows stopped'); // the sweep's stop is async now
  assert.ok(existsSync(cwd), 'the worktree stays after the stop');
  assert.ok(!logists.byAgent('gitops')!.live, 'the entry is not live');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say second"}');
  await wait(() => texts(w.meta.id, 'gitops').includes('second'), 'the logist said second');
  const second = sessionIds(w.meta.id, 'gitops');
  assert.equal(second.length, 2); // a fresh SDK session, no resume
  assert.notEqual(second[1], second[0]);
  assert.equal(spawnCount(w.meta.id, 'gitops'), 1); // the same entry, no new agent
  assert.equal(agentOf(w.meta.id, 'gitops').cwd, cwd); // the same worktree
  logistClock.now = () => Date.now();
  stopLogist('t2', 'gitops', w.meta.id);
});

test('over the cap a spawn is refused with the plain message listing the live logists; a send to a live one is never refused', async () => {
  const w = ws9('t3', 'logists cap');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"a","message":"say a one"}');
  await wait(() => texts(w.meta.id, 'a').includes('a one'), 'logist a said a one');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"b","message":"say b one"}');
  await wait(() => texts(w.meta.id, 'b').includes('b one'), 'logist b said b one');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"c","message":"say c one"}\nresult');
  const refused = () => texts(w.meta.id, 'arbiter').some((t) => t.includes('The live-logist cap (2) is reached, c cannot start.'));
  await wait(refused, 'the cap refusal reached the arbiter');
  const capText = texts(w.meta.id, 'arbiter').find((t) => t.includes('The live-logist cap (2) is reached, c cannot start.'))!;
  assert.ok(capText.includes(`- a (workspace ${w.meta.id})`), capText);
  assert.ok(capText.includes(`- b (workspace ${w.meta.id})`), capText);
  assert.equal(spawnCount(w.meta.id, 'c'), 0, 'c was never spawned');
  // Reuse is checked before the cap: a send to a live logist goes through.
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"a","message":"say a two"}');
  await wait(() => texts(w.meta.id, 'a').includes('a two'), 'logist a said a two');
  stopLogist('t3', 'a', w.meta.id);
  stopLogist('t3', 'b', w.meta.id);
});

test('a server-scope logist is one session across the squad workspaces; a stop from another workspace stops the shared session; a workspace-scope one is per workspace', async () => {
  const w1 = ws9('t4', 'logists shared one');
  const w2 = ws9('t4', 'logists shared two');
  tell(w1, 'tool mcp__jarvis__send_to_agent {"id":"shared","message":"say from one"}');
  await wait(() => texts(w1.meta.id, 'shared').includes('from one'), 'the shared logist said from one');
  assert.equal(spawnCount(w1.meta.id, 'shared'), 1);
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"shared","message":"say from two"}');
  await wait(() => texts(w1.meta.id, 'shared').includes('from two'), 'the send from w2 reached the same session');
  assert.equal(spawnCount(w1.meta.id, 'shared'), 1); // one session for the whole squad
  assert.equal(spawnCount(w2.meta.id, 'shared'), 0);
  // A workspace-scope logist is a separate entry per workspace.
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"own","message":"say own two"}');
  await wait(() => texts(w2.meta.id, 'own').includes('own two'), 'the own logist of w2 said own two');
  assert.equal(spawnCount(w2.meta.id, 'own'), 1);
  assert.equal(spawnCount(w1.meta.id, 'own'), 0);
  // The stop_agent grant: another workspace of the squad stops the shared session.
  tell(w2, 'tool mcp__jarvis__stop_agent {"id":"shared"}');
  await wait(() => status(w1.meta.id, 'shared') === 'stopped', 'the shared session stopped');
  assert.ok(!logists.byAgent('shared')!.live, 'the shared entry is not live');
  stopLogist('t4', 'own', w2.meta.id);
});

test('a shared logist reports each send to the arbiter of the workspace that sent it, not to the owner\'s; two sends in flight each get their own reply', async () => {
  const w1 = ws9('t10', 'logists route one');
  const w2 = ws9('t10', 'logists route two');
  const arbiterGets = (ws: string, what: string) => events(ws).some((e) => e.type === 'routed' && e.to === 'arbiter' && e.text.includes(what));
  tell(w1, 'tool mcp__jarvis__send_to_agent {"id":"relay","message":"say left one"}');
  await wait(() => texts(w1.meta.id, 'relay').includes('left one'), 'the first turn runs');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"relay","message":"say right two"}'); // while the first turn is still in flight
  await wait(() => texts(w1.meta.id, 'relay').includes('right two'), 'the second send reached the same session');
  assert.equal(spawnCount(w1.meta.id, 'relay'), 1); // one session for the whole squad
  assert.equal(spawnCount(w2.meta.id, 'relay'), 0);
  await wait(() => arbiterGets(w1.meta.id, 'left one'), 'the owner arbiter got the report of its own send');
  await wait(() => arbiterGets(w2.meta.id, 'right two'), 'the sender arbiter got the report of its send');
  assert.ok(!arbiterGets(w2.meta.id, 'left one'), 'the second workspace did not get the first send\'s report');
  assert.ok(!arbiterGets(w1.meta.id, 'right two'), 'the owner arbiter did not get the second send\'s report');
  stopLogist('t10', 'relay', w2.meta.id);
});

test('a folded turn answers a foreign sender once: two sends from the second workspace get one report, the owner none', async () => {
  const w1 = ws9('t11', 'logists fold owner');
  const w2 = ws9('t11', 'logists fold sender');
  tell(w1, 'tool mcp__jarvis__send_to_agent {"id":"folda","message":"say warm up"}');
  await wait(() => texts(w1.meta.id, 'folda').includes('warm up'), 'the owner started the logist');
  await wait(() => status(w1.meta.id, 'folda') === 'idle', 'the warm-up turn ended');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"folda","message":"sleep 300\\nfold\\nsay left two"}');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"folda","message":"say right two"}'); // lands while the first turn sleeps, the fold runs it inside that turn
  await wait(() => texts(w1.meta.id, 'folda').includes('right two'), 'the folded turn ran both sends');
  const tagged = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.text.includes('squad logist folda'));
  await wait(() => tagged(w2.meta.id).length > 0, 'the sender got the report of the folded turn');
  assert.equal(tagged(w2.meta.id).length, 1, 'one report, though the turn answered two sends');
  assert.ok(tagged(w2.meta.id)[0]!.text.includes('left two') && tagged(w2.meta.id)[0]!.text.includes('right two'), 'the report answers both sends');
  assert.equal(tagged(w1.meta.id).length, 0, 'the owner got no tagged report');
  assert.ok(!events(w1.meta.id).some((e) => e.type === 'routed' && e.to === 'arbiter' && (e.text.includes('left two') || e.text.includes('right two'))), 'the owner arbiter heard nothing of the sender\'s sends');
  stopLogist('t11', 'folda', w1.meta.id);
});

test('a folded turn with the owner\'s own send and a foreign one reports to both: the owner through the parent route, the sender tagged', async () => {
  const w1 = ws9('t11', 'logists foldmix owner');
  const w2 = ws9('t11', 'logists foldmix sender');
  tell(w1, 'tool mcp__jarvis__send_to_agent {"id":"foldb","message":"sleep 300\\nfold\\nsay owner word"}');
  await wait(() => logists.byAgent('foldb', w1.meta.id)?.live === true, 'the owner logist is live'); // the spawn is async: without this the sender would spawn a session of its own
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"foldb","message":"say sender word"}'); // lands while the owner's turn sleeps
  await wait(() => texts(w1.meta.id, 'foldb').includes('sender word'), 'the folded turn ran both sends');
  const own = () => events(w1.meta.id).some((e) => e.type === 'routed' && e.to === 'arbiter' && e.from === 'foldb' && e.finish === true);
  await wait(own, 'the owner arbiter got its own report through the parent route');
  assert.ok(events(w1.meta.id).some((e) => e.type === 'result' && e.agentId === 'foldb' && (e.text as string).includes('owner word')), 'the report answers the owner\'s own send');
  const tagged = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.text.includes('squad logist foldb'));
  await wait(() => tagged(w2.meta.id).length > 0, 'the sender got the tagged report');
  assert.equal(tagged(w2.meta.id).length, 1, 'one tagged report');
  assert.ok(tagged(w2.meta.id)[0]!.text.includes('sender word'), 'the tagged report answers the sender\'s message');
  assert.equal(tagged(w1.meta.id).length, 0, 'the owner got no tagged report');
  stopLogist('t11', 'foldb', w1.meta.id);
});

test('an interrupted turn consumes its sender entry: the queued send of a third workspace reports to itself, not to the interrupted sender', async () => {
  const w1 = ws9('t12', 'logists stop owner');
  const w2 = ws9('t12', 'logists stop sender');
  const w3 = ws9('t12', 'logists stop third');
  tell(w1, 'tool mcp__jarvis__send_to_agent {"id":"stopper","message":"say warm up"}');
  await wait(() => texts(w1.meta.id, 'stopper').includes('warm up'), 'the owner started the logist');
  await wait(() => status(w1.meta.id, 'stopper') === 'idle', 'the warm-up turn ended');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"stopper","message":"slowinterrupt 400\\nsleep 5000\\nsay left word"}');
  await wait(() => status(w1.meta.id, 'stopper') === 'running', 'the sender\'s turn is in flight');
  stopLogist('t12', 'stopper', w3.meta.id); // the stop grant: interrupts the turn in flight, its result takes 400 ms
  tell(w3, 'tool mcp__jarvis__send_to_agent {"id":"stopper","message":"say right word"}'); // lands in the interrupt window: the same session stays, its turn queues
  await wait(() => texts(w1.meta.id, 'stopper').includes('right word'), 'the queued send ran after the interrupted turn');
  const tagged = (ws: string) => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.text.includes('squad logist stopper'));
  try { await wait(() => tagged(w3.meta.id).length > 0, 'the third workspace got its report'); } catch (e) {
    for (const w of [w1, w2, w3]) console.log('DEBUG', w.meta.id, JSON.stringify(events(w.meta.id).filter((e) => ['routed', 'status', 'session', 'spawned'].includes(e.type)).map((e) => ({ t: e.type, to: e.to, from: e.from, id: e.agentId ?? e.agent?.id, s: e.status, text: (e.text ?? '').slice(0, 120) }))));
    throw e;
  }
  assert.equal(tagged(w3.meta.id).length, 1, 'one tagged report, answering its own send');
  assert.ok(tagged(w3.meta.id)[0]!.text.includes('right word'), 'the report answers the queued send');
  assert.equal(tagged(w2.meta.id).length, 0, 'the interrupted sender got no report of the later turn');
  stopLogist('t12', 'stopper', w1.meta.id);
});

test('an alwaysOn logist does not spawn at workspace open: the first send spawns it, its first turn is that message, and the idle sweep never stops it', async () => {
  const w = ws9('t5', 'logists always');
  assert.equal(spawnCount(w.meta.id, 'keeper'), 0, 'no spawn at workspace open');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say kept"}');
  await wait(() => texts(w.meta.id, 'keeper').includes('kept'), 'the keeper said kept');
  assert.equal(spawnCount(w.meta.id, 'keeper'), 1);
  assert.equal(sessionIds(w.meta.id, 'keeper').length, 1);
  assert.ok(texts(w.meta.id, 'keeper')[0]!.includes('kept'), 'the first turn was the message, not the description');
  let now = Date.now();
  logistClock.now = () => now;
  now += 61_000; // past the 1-minute TTL of the test squads file
  assert.equal(logists.sweep().filter((e) => e.workspaceId === w.meta.id).length, 0, 'alwaysOn is never TTL-stopped');
  logistClock.now = () => Date.now();
  assert.ok(logists.byAgent('keeper', w.meta.id)?.live, 'the keeper entry is still live');
  stopLogist('t5', 'keeper', w.meta.id);
});

test('a run is recorded under the key of the connection its session went through', async () => {
  const w = ws9('t6', 'logists health');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"probe","message":"say ok"}');
  await wait(() => texts(w.meta.id, 'probe').includes('ok'), 'the probe logist said ok');
  await wait(() => 'c1|http://127.0.0.1:9' in health.current.outcomes, 'the outcome landed on the connection key');
  assert.equal(health.current.outcomes['c1|http://127.0.0.1:9'].ok, true);
  stopLogist('t6', 'probe', w.meta.id);
});

test('archiving a workspace releases its logist entries (an idle live one passes the busy gate): the cap slots free', async () => {
  const w = ws9('t5', 'logists archive'); // keeper is alwaysOn
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say arch k"}');
  await wait(() => texts(w.meta.id, 'keeper').includes('arch k'), 'the keeper said arch k');
  await wait(() => (status(w.meta.id, 'keeper') ?? 'idle') === 'idle', 'the keeper turn ended');
  assert.ok(logists.byAgent('keeper', w.meta.id)?.live, 'the keeper entry is live');
  await archiveWorkspace(w.meta.id); // an idle live logist does not block the archive
  assert.equal(logists.entries().filter((e) => e.workspaceId === w.meta.id).length, 0, 'no registry entry of the archived workspace remains');
  assert.equal(logists.byAgent('keeper', w.meta.id), undefined, 'the keeper entry is gone');
  // The freed slot (the cap is 2) takes two fresh logists on another workspace.
  const w2 = ws9('t3', 'logists archive two');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"a","message":"say arch a"}');
  await wait(() => texts(w2.meta.id, 'a').includes('arch a'), 'logist a said arch a');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"b","message":"say arch b"}');
  await wait(() => texts(w2.meta.id, 'b').includes('arch b'), 'logist b said arch b');
  stopLogist('t3', 'a', w2.meta.id);
  stopLogist('t3', 'b', w2.meta.id);
});

test('deleting a logist agent is refused with a pointer at stop_agent', async () => {
  const w = ws9('t2', 'logists delete guard');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"gitops","message":"say guarded"}');
  await wait(() => texts(w.meta.id, 'gitops').includes('guarded'), 'the logist said guarded');
  await assert.rejects(() => w.deleteAgent('gitops'), /is a logist of squad t2, stop it with stop_agent/);
  stopLogist('t2', 'gitops', w.meta.id);
});

test('a squad switch releases the old squad\'s entries: an alwaysOn cap slot frees and a spawn works after', async () => {
  const w1 = ws9('t5', 'logists switch one'); // keeper is alwaysOn: one live slot once sent to
  tell(w1, 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say sw k"}');
  await wait(() => texts(w1.meta.id, 'keeper').includes('sw k'), 'the keeper said sw k');
  await wait(() => (status(w1.meta.id, 'keeper') ?? 'idle') === 'idle', 'the keeper turn ended');
  const w2 = ws9('t3', 'logists switch two');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"a","message":"say sw a"}');
  await wait(() => texts(w2.meta.id, 'a').includes('sw a'), 'logist a said sw a'); // two live: the cap is full
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"b","message":"say sw b"}\nresult');
  await wait(() => texts(w2.meta.id, 'arbiter').some((t) => t.includes('The live-logist cap (2) is reached, b cannot start.')), 'b was refused over the cap');
  await w1.setSquad('t8'); // nothing alwaysOn on t8: the old squad's entry must go
  assert.equal(logists.entries().filter((e) => e.workspaceId === w1.meta.id).length, 0, 'the old squad\'s entry was released');
  tell(w2, 'tool mcp__jarvis__send_to_agent {"id":"b","message":"say sw b two"}');
  await wait(() => texts(w2.meta.id, 'b').includes('sw b two'), 'b spawned once the switch freed the slot');
  stopLogist('t3', 'a', w2.meta.id);
  stopLogist('t3', 'b', w2.meta.id);
});

test('a same-id logist after a squad switch reparents the registry entry: byAgent marks the current one and a long turn survives the TTL', async () => {
  const w = ws9('t5', 'logists reparent'); // keeper, alwaysOn, on t5
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say rep"}');
  await wait(() => texts(w.meta.id, 'keeper').includes('rep'), 'the keeper said rep');
  await wait(() => (status(w.meta.id, 'keeper') ?? 'idle') === 'idle', 'the keeper turn ended');
  await w.setSquad('t7'); // t7 has a logist with the same id, not alwaysOn
  assert.equal(logists.byAgent('keeper', w.meta.id), undefined, 'the t5 entry was released');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say reparented"}');
  await wait(() => texts(w.meta.id, 'keeper').includes('reparented'), 'the t7 keeper said reparented');
  const e = logists.byAgent('keeper', w.meta.id)!;
  assert.equal(e.squadId, 't7', 'byAgent resolves to the current entry, not a stale t5 one');
  // The clock past the TTL with a turn in flight: the current entry is protected, then stopped when it ends.
  let now = Date.now();
  logistClock.now = () => now;
  now += 61_000; // past the 1-minute TTL of the test squads file
  logists.beginTurn('keeper', w.meta.id);
  assert.equal(logists.byAgent('keeper', w.meta.id)!.turnInFlight, true, 'beginTurn marked the current entry');
  assert.equal(logists.sweep().filter((x) => x.logistId === 'keeper' && x.workspaceId === w.meta.id).length, 0, 'the turn in flight was not TTL-stopped');
  logists.endTurn('keeper', w.meta.id);
  assert.equal(logists.sweep().filter((x) => x.logistId === 'keeper' && x.workspaceId === w.meta.id).length, 1, 'the turn over, the idle TTL stopped it');
  logistClock.now = () => Date.now();
});

test('two workspaces keep their own live entries for the same workspace-scope logist: the second spawn kills nothing', async () => {
  const wA = ws9('t4', 'logists two live a');
  const wB = ws9('t4', 'logists two live b');
  tell(wA, 'tool mcp__jarvis__send_to_agent {"id":"own","message":"say n1 a"}');
  await wait(() => texts(wA.meta.id, 'own').includes('n1 a'), "A's own logist said n1 a");
  tell(wB, 'tool mcp__jarvis__send_to_agent {"id":"own","message":"say n1 b"}');
  await wait(() => texts(wB.meta.id, 'own').includes('n1 b'), "B's own logist said n1 b"); // B's first use must not release A's live entry
  assert.equal(logists.byAgent('own', wA.meta.id)?.live, true, "A's entry is live");
  assert.equal(logists.byAgent('own', wB.meta.id)?.live, true, "B's entry is live");
  assert.equal(status(wA.meta.id, 'own') ?? 'idle', 'idle', "A's session was not stopped by B's spawn");
  assert.equal(spawnCount(wA.meta.id, 'own'), 1);
  assert.equal(spawnCount(wB.meta.id, 'own'), 1); // two sessions, one per workspace
  // The pump marks its own workspace's entry: a turn flag on B's key leaves A's entry alone.
  logists.beginTurn('own', wB.meta.id);
  assert.equal(logists.byAgent('own', wB.meta.id)!.turnInFlight, true, 'B is marked');
  assert.equal(logists.byAgent('own', wA.meta.id)!.turnInFlight, false, 'A is not marked by B');
  logists.endTurn('own', wB.meta.id);
  stopLogist('t4', 'own', wA.meta.id);
  stopLogist('t4', 'own', wB.meta.id);
});

test('a fresh logist starts a new SDK session on every send, over the same entry and worktree', async () => {
  const w = ws9('t9', 'logists fresh');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"sage","message":"say fresh one"}');
  await wait(() => texts(w.meta.id, 'sage').includes('fresh one'), 'the fresh logist said fresh one');
  await wait(() => (status(w.meta.id, 'sage') ?? 'idle') === 'idle', 'the first turn ended');
  const one = sessionIds(w.meta.id, 'sage').length;
  const cwd = agentOf(w.meta.id, 'sage').cwd;
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"sage","message":"say fresh two"}');
  await wait(() => texts(w.meta.id, 'sage').includes('fresh two'), 'the fresh logist said fresh two');
  await wait(() => sessionIds(w.meta.id, 'sage').length > one, 'the second send started a new SDK session');
  assert.equal(spawnCount(w.meta.id, 'sage'), 1); // the same agent entry, no new one
  assert.equal(agentOf(w.meta.id, 'sage').cwd, cwd); // the same worktree
  assert.equal(status(w.meta.id, 'sage'), 'idle');
  stopLogist('t9', 'sage', w.meta.id);
});

test('send_to_agent to a missing logist id fails cleanly: no agent, no spawn', async () => {
  const w = ws9('t3', 'logists missing id');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"nobody","message":"say hi"}\nresult');
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t.includes('no agent nobody')), 'the missing id failed cleanly');
  assert.equal(logists.entries().filter((e) => e.workspaceId === w.meta.id).length, 0, 'no registry entry was made');
});

test('a released logist keeps its worktree through the restart stop, and list_agents still marks it', async () => {
  // A real git project, so the logist runs in a real worktree that a plain tidy would remove while it is clean.
  const proj = mkdtempSync(join(tmpdir(), 'jarvis-n2-proj-'));
  const git = (...a: string[]) => execFileSync('git', ['-C', proj, ...a], { stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@t');
  writeFileSync(join(proj, 'f'), 'v1\n');
  git('add', 'f');
  git('commit', '-qm', 'init');
  // 'switched' of t8: no other test leaves a registry entry under that id, so nothing masks a missing marker.
  const w = addWorkspace('logists n2', proj, {}, undefined, undefined, undefined, undefined, 't8');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"switched","message":"say n2"}');
  await wait(() => texts(w.meta.id, 'switched').includes('n2'), 'the switched logist said n2');
  await wait(() => (status(w.meta.id, 'switched') ?? 'idle') === 'idle', 'the switched turn ended');
  const cwd = agentOf(w.meta.id, 'switched').cwd;
  assert.ok(existsSync(cwd), 'the worktree exists');
  await w.setSquad('t5'); // releases the entry; restartSessions stops the agent and its pump end runs tidy
  assert.equal(status(w.meta.id, 'switched'), 'stopped', 'the switched agent stopped');
  w.cleanup(); // tidy directly, not only through the pump end: a released logist must still keep its worktree
  assert.ok(existsSync(cwd), 'the released logist keeps its worktree through tidy');
  tell(w, 'tool mcp__jarvis__list_agents {}\nresult');
  await wait(() => texts(w.meta.id, 'arbiter').some((t) => t.split('\n').some((l: string) => l.startsWith('switched ') && l.includes('(logist)'))), 'list_agents still marks the released logist');
});

test('a logist dropped from the squads file releases its entry: deleteAgent works on the leftover agent', async () => {
  const w = ws9('t8', 'logists n3');
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"switched","message":"say n3"}');
  await wait(() => texts(w.meta.id, 'switched').includes('n3'), 'the switched logist said n3');
  assert.ok(logists.byAgent('switched', w.meta.id)?.live, 'the entry is live');
  await assert.rejects(() => w.deleteAgent('switched'), /is a logist of squad t8/); // the entry still claims the agent
  // The squads file without the t8 logist, as the Squads dialog would write it.
  writeSquadsFile(data, { mcpServers: { playwright: PW }, maxLiveLogists: 2, squads: SQUADS.map((s) => s.id === 't8' ? testSquad({ id: 't8' }) : s) });
  const gone = pruneLogists();
  assert.deepEqual(gone.map((e) => [e.logistId, e.workspaceId]), [['switched', w.meta.id]], 'only the dropped logist was released');
  assert.equal(logists.byAgent('switched', w.meta.id), undefined, 'its entry is gone');
  await wait(() => status(w.meta.id, 'switched') === 'stopped', 'its live session was stopped by the release'); // the release's stop is async
  // The earlier test's kept git worktree sits in the same worktrees dir: discard is about those files, not the logist refusal.
  await w.deleteAgent('switched', 'discard'); // no registry entry claims it any more: the leftover agent deletes
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
let keeperWs = '';
test('an unparseable or missing squads file makes pruneLogists skip: live entries stay live', async () => {
  const w = ws9('t5', 'logists n4');
  keeperWs = w.meta.id;
  tell(w, 'tool mcp__jarvis__send_to_agent {"id":"keeper","message":"say n4"}');
  await wait(() => texts(w.meta.id, 'keeper').includes('n4'), 'the keeper logist said n4');
  assert.ok(logists.byAgent('keeper', keeperWs)?.live, 'the entry is live');
  const file = join(data, 'jarvis', 'squads.json');
  const valid = readFileSync(file, 'utf8');
  writeFileSync(file, '{ torn save'); // a parse failure must not read as "every squad is gone"
  assert.deepEqual(pruneLogists(), [], 'an unparseable file prunes nothing');
  assert.ok(logists.byAgent('keeper', keeperWs)?.live, 'the entry survived the broken file');
  rmSync(file);
  assert.deepEqual(pruneLogists(), [], 'a missing file prunes nothing either');
  assert.ok(logists.byAgent('keeper', keeperWs)?.live, 'the entry survived the missing file');
  writeFileSync(file, valid); // put the store back for the next test
});

test('a valid store with zero squads still prunes: every entry references a squad that no longer exists', () => {
  assert.ok(logists.byAgent('keeper', keeperWs), 'the previous test left the keeper entry');
  writeSquadsFile(data, { mcpServers: { playwright: PW }, maxLiveLogists: 2, squads: [] });
  const gone = pruneLogists();
  assert.ok(gone.some((e) => e.logistId === 'keeper' && e.workspaceId === keeperWs), 'the empty store released the keeper');
  assert.equal(logists.byAgent('keeper', keeperWs), undefined, 'its entry is gone');
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
