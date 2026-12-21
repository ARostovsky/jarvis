// The logist lifecycle (plan 3.5) over a fake clock and fake spawn/stop hooks: nothing real runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogists, type LogistEntry, type Logists, type SendDecision, type SpawnContext, type SpawnResult } from '../../src/agents/logists.ts';
import type { Logist } from '../../src/agents/squads.ts';

const MIN = 60_000;
const logist = (over: Partial<Logist> = {}): Logist => ({ id: 'git-ops', description: 'git work', model: 'sonnet', effort: 'low', ...over });
// The two decision unions narrowed to plain values, so the assertions below stay readable.
const agentOf = (d: SendDecision) => (d.kind === 'refused' ? undefined : d.agentId);
const entryOf = (d: SendDecision) => (d.kind === 'refused' ? undefined : d.entry);

// A fake rig: advance moves the fake clock, spawns and stops record every hook call and result. The spawn hook
// mirrors the T8 contract: a respawn reuses the agent entry id and worktree it is handed, a fresh spawn makes new ones.
function rig(opts: { ttl?: number; max?: number; badStop?: 'workspace' | 'agent' } = {}) {
  let t = 0;
  const spawns: { logist: Logist; ctx: SpawnContext; made: SpawnResult }[] = [];
  const stops: LogistEntry[] = [];
  const L: Logists = createLogists({
    ttlMinutes: opts.ttl ?? 30,
    maxLive: opts.max ?? 8,
    now: () => t,
    spawn: async (g, ctx) => {
      const id = ctx.agentId ?? `${g.id}@${ctx.workspaceId}`;
      const made: SpawnResult = { id, ...(ctx.worktree ? { worktree: ctx.worktree } : ctx.scope === 'workspace' ? { worktree: `wt-${id}` } : {}) };
      spawns.push({ logist: g, ctx, made });
      return made;
    },
    // badStop mimics the wiring failures that used to escape the sweep: the owner workspace is gone, or the
    // agent entry was deleted.
    stop: (e) => {
      stops.push(e);
      if (opts.badStop) throw new Error(opts.badStop === 'workspace' ? `no workspace ${e.workspaceId}` : `no agent ${e.agentId}`);
    },
  });
  return { L, advance: (min: number) => (t += min * MIN), spawns, stops };
}

test('a send spawns the logist once, a second send reuses the live session', async () => {
  const { L, spawns } = rig();
  assert.equal(L.ttlMinutes, 30); // the squad-file defaults
  assert.equal(L.maxLive, 8);
  const a = await L.resolveSend('sq', logist(), 'ws1');
  assert.equal(a.kind, 'spawn');
  const b = await L.resolveSend('sq', logist(), 'ws1');
  assert.equal(b.kind, 'reuse');
  assert.equal(agentOf(b), agentOf(a));
  assert.equal(spawns.length, 1); // spawned once, the second send reused it
});

test('idle TTL stops the session; a later send respawns through the same entry and worktree', async () => {
  const { L, advance, spawns, stops } = rig();
  const first = await L.resolveSend('sq', logist(), 'ws1');
  assert.equal(first.kind, 'spawn');
  assert.equal(entryOf(first)?.live, true);
  advance(29);
  assert.equal(L.sweep().length, 0); // a minute under the TTL: still alive
  advance(1);
  const swept = L.sweep();
  assert.equal(swept.length, 1);
  assert.equal(stops.length, 1);
  assert.equal(swept[0]?.agentId, agentOf(first));
  assert.equal(entryOf(first)?.live, false); // stopped, but the entry survives (stop-keeps-worktree)
  const again = await L.resolveSend('sq', logist(), 'ws1');
  assert.equal(again.kind, 'respawn');
  assert.equal(agentOf(again), agentOf(first)); // same agent entry, only the session is fresh
  assert.equal(entryOf(again), entryOf(first)); // no new registry entry per cycle
  assert.equal(spawns.length, 2);
  assert.equal(spawns[1]!.ctx.worktree, spawns[0]!.made.worktree); // the hook was handed the old worktree: no new worktree per cycle
  assert.equal(entryOf(again)?.worktree, spawns[0]!.made.worktree);
  assert.equal(entryOf(again)?.live, true);
});

test('a send reusing the live session resets its idle clock', async () => {
  const { L, advance } = rig();
  const a = await L.resolveSend('sq', logist(), 'ws1');
  advance(20);
  assert.equal((await L.resolveSend('sq', logist(), 'ws1')).kind, 'reuse'); // the second send is a write
  advance(29);
  assert.equal(L.sweep().length, 0); // 49 minutes since the spawn, but only 29 since the reuse
  advance(1);
  assert.equal(L.sweep().length, 1); // 30 minutes since the last write
});

test('a logist with a turn in flight is never TTL-stopped', async () => {
  const { L, advance } = rig();
  const a = await L.resolveSend('sq', logist(), 'ws1');
  L.beginTurn(agentOf(a)!);
  advance(60);
  assert.equal(L.sweep().length, 0); // the turn protects it, however long ago the last write was
  L.endTurn(agentOf(a)!);
  assert.equal(L.sweep().length, 1); // the turn over, the idle TTL applies again (the last write was an hour ago)
});

test('a write to the logist resets its idle clock', async () => {
  const { L, advance } = rig();
  const a = await L.resolveSend('sq', logist(), 'ws1');
  advance(20);
  L.noteWrite(agentOf(a)!); // a system note, say
  advance(20);
  assert.equal(L.sweep().length, 0); // 20 minutes since the write
  advance(10);
  assert.equal(L.sweep().length, 1); // 30 minutes since the write
});

test('the cap refuses the ninth live logist with a plain message that lists the live logists with their workspaces', async () => {
  const { L } = rig({ max: 8 });
  const ids = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9'];
  for (const id of ids.slice(0, 4)) assert.equal((await L.resolveSend('sq', logist({ id }), 'ws1')).kind, 'spawn');
  for (const id of ids.slice(4, 8)) assert.equal((await L.resolveSend('sq', logist({ id }), 'ws2')).kind, 'spawn');
  const ninth = await L.resolveSend('sq', logist({ id: 'l9' }), 'ws1');
  assert.equal(ninth.kind, 'refused');
  assert.ok(ninth.kind === 'refused' && ids.slice(0, 8).every((id) => ninth.message.includes(id)));
  assert.ok(ninth.kind === 'refused' && ninth.message.includes('ws1') && ninth.message.includes('ws2'));
  assert.ok(ninth.kind === 'refused' && ninth.message.includes('Stop one of them'));
  // The grant as it is: cross-workspace stop_agent reaches a server-scope logist only.
  assert.ok(ninth.kind === 'refused' && ninth.message.includes('stop_agent stops a shared server-scope logist from any workspace of the squad, a workspace-scope one only from its own workspace.'));
  assert.ok(ninth.kind === 'refused' && !ninth.message.includes('may stop one of another workspace'));
  assert.equal((await L.resolveSend('sq', logist({ id: 'l3' }), 'ws1')).kind, 'reuse'); // a send to a live one is no spawn: never refused
  assert.equal((await L.resolveSend('sq', logist({ id: 'l9' }), 'ws1')).kind, 'refused'); // still full
  assert.equal(L.requestStop('sq', logist({ id: 'l1' }), 'ws1').kind, 'stopped');
  assert.equal((await L.resolveSend('sq', logist({ id: 'l9' }), 'ws1')).kind, 'spawn'); // the freed slot takes it
});

test('an alwaysOn logist spawns on its first send like any other, then never idles out', async () => {
  const { L, advance } = rig();
  const on = logist({ id: 'browser', mode: 'alwaysOn' });
  assert.equal((await L.resolveSend('sq', on, 'ws1')).kind, 'spawn'); // the first send spawns it, no eager start
  advance(600);
  assert.equal(L.sweep().length, 0); // alwaysOn is never TTL-stopped
  assert.equal((await L.resolveSend('sq', on, 'ws1')).kind, 'reuse'); // a later send reuses the live session
  assert.equal(L.requestStop('sq', on, 'ws1').kind, 'stopped'); // an explicit stop still stops it
  assert.equal((await L.resolveSend('sq', on, 'ws1')).kind, 'respawn'); // the next send respawns through the same entry
});

test('a fresh logist starts a new session on every send: the live one is stopped first, the entry and worktree stay', async () => {
  const { L, advance, spawns, stops } = rig();
  const sage = logist({ id: 'sage', mode: 'fresh' });
  const a = await L.resolveSend('sq', sage, 'ws1');
  assert.equal(a.kind, 'spawn');
  assert.equal(entryOf(a)?.mode, 'fresh');
  const b = await L.resolveSend('sq', sage, 'ws1');
  assert.equal(b.kind, 'respawn'); // never a reuse: the previous session was stopped, a fresh one spawned
  assert.equal(agentOf(b), agentOf(a)); // the same entry
  assert.deepEqual(stops.map((e) => e.logistId), ['sage']); // one idle-sweep-style stop per send
  assert.equal(spawns.length, 2); // the respawn reused the agent entry id it was handed
  assert.equal(entryOf(b)?.worktree, entryOf(a)?.worktree);
  assert.equal((await L.resolveSend('sq', logist({ id: 'plain' }), 'ws2')).kind, 'spawn'); // a default logist still reuses
  assert.equal((await L.resolveSend('sq', logist({ id: 'plain' }), 'ws2')).kind, 'reuse');
  assert.equal(stops.length, 1); // only the fresh mode stopped something
  L.requestStop('sq', logist({ id: 'plain' }), 'ws2');
  advance(31);
  assert.equal(L.sweep().length, 1); // an idle fresh logist is still TTL-stopped like a default one
  assert.equal((await L.resolveSend('sq', sage, 'ws1')).kind, 'respawn');
});

test('a server-scope logist is one session for the whole squad, owned by the first workspace; any workspace of the squad may stop it', async () => {
  const { L } = rig();
  const browser = logist({ id: 'browser', scope: 'server' });
  const a = await L.resolveSend('sq', browser, 'ws1');
  assert.equal(a.kind, 'spawn');
  assert.equal(entryOf(a)?.workspaceId, 'ws1'); // the first workspace that used it owns it
  assert.equal(entryOf(a)?.worktree, undefined); // server scope has no worktree
  const b = await L.resolveSend('sq', browser, 'ws2');
  assert.equal(b.kind, 'reuse');
  assert.equal(agentOf(b), agentOf(a)); // one session across the workspaces of the squad
  const cross = L.requestStop('sq', browser, 'ws2');
  assert.equal(cross.kind, 'stopped'); // naming the logist stops the shared session from any workspace
  assert.equal(cross.entry.workspaceId, 'ws1'); // the owner field survives the cross-workspace stop
  const c = await L.resolveSend('sq', browser, 'ws2'); // another workspace wakes it
  assert.equal(c.kind, 'respawn');
  assert.equal(agentOf(c), agentOf(a));
  assert.equal(entryOf(c)?.workspaceId, 'ws1'); // the owner persists across the stop/respawn cycle
});

test('a workspace-scope logist has one session per workspace of the squad', async () => {
  const { L } = rig();
  const g = logist();
  const a = await L.resolveSend('sq', g, 'ws1');
  const b = await L.resolveSend('sq', g, 'ws2');
  assert.equal(a.kind, 'spawn');
  assert.equal(b.kind, 'spawn');
  assert.notEqual(agentOf(a), agentOf(b)); // two sessions, one per workspace
  assert.equal(entryOf(b)?.worktree !== undefined, true);
  assert.equal(L.requestStop('sq', g, 'ws1').kind, 'stopped');
  assert.equal(entryOf(b)?.live, true); // ws2's session is untouched
  assert.equal(L.requestStop('sq', g, 'ws2').kind, 'stopped');
  assert.equal(L.requestStop('sq', g, 'ws2').kind, 'none'); // already stopped: nothing live to stop
});

test('the sweep never throws on a failing stop hook: the dead entry is removed and its cap slot frees', async () => {
  for (const badStop of ['workspace', 'agent'] as const) {
    const { L, advance, stops } = rig({ max: 1, badStop });
    const a = await L.resolveSend('sq', logist(), 'ws1');
    assert.equal(a.kind, 'spawn');
    advance(31); // past the TTL
    let swept: LogistEntry[] = [];
    assert.doesNotThrow(() => { swept = L.sweep(); }, `the sweep survived a stop hook that throws (${badStop})`);
    assert.equal(swept.length, 0); // nothing was stopped: the hook failed
    assert.equal(stops.length, 1); // the hook was tried
    assert.equal(L.byAgent(agentOf(a)!), undefined); // the unreachable entry is gone, not left live
    assert.equal((await L.resolveSend('sq', logist({ id: 'other' }), 'ws1')).kind, 'spawn'); // the cap slot freed
  }
});

test('release stops a live entry through the hook and removes it; a dead entry goes without a stop', async () => {
  const { L, stops } = rig();
  const a = await L.resolveSend('sq', logist(), 'ws1');
  L.release(entryOf(a)!);
  assert.equal(stops.length, 1); // the live entry was stopped first
  assert.equal(L.entries().length, 0);
  const b = await L.resolveSend('sq', logist(), 'ws1');
  assert.equal(b.kind, 'spawn'); // a fresh entry takes the released key
  L.requestStop('sq', logist(), 'ws1'); // stopped: a dead entry now
  const before = stops.length;
  L.release(L.entries()[0]!);
  assert.equal(stops.length, before); // no stop hook call for a dead entry
  assert.equal(L.entries().length, 0);
});

test('release removes the entry even when its stop hook throws (the owner is gone)', async () => {
  const { L } = rig({ badStop: 'workspace' });
  const a = await L.resolveSend('sq', logist(), 'ws1');
  assert.doesNotThrow(() => L.release(entryOf(a)!));
  assert.equal(L.entries().length, 0); // gone anyway: the cap slot frees
});

test('adopt registers a restored live session: the next send reuses it', async () => {
  const { L } = rig();
  const g = logist();
  const e = L.adopt('sq', g, 'ws1', 'agent-x', 'wt-x');
  assert.equal(e.live, true);
  const d = await L.resolveSend('sq', g, 'ws1');
  assert.equal(d.kind, 'reuse');
  assert.equal(agentOf(d), 'agent-x');
  assert.equal(entryOf(d)?.worktree, 'wt-x');
  // a server-scope restore keeps its owner: another workspace may still stop it by naming the logist
  const browser = logist({ id: 'browser', scope: 'server' });
  L.adopt('sq', browser, 'ws1', 'agent-b');
  assert.equal(L.requestStop('sq', browser, 'ws2').kind, 'stopped');
});

test('two concurrent sends to one cold logist spawn it once: the decision is serialized per logist key', async () => {
  const spawns: SpawnContext[] = [];
  let release!: () => void;
  const L = createLogists({
    spawn: async (g, ctx) => { spawns.push(ctx); await new Promise<void>((r) => { release = r; }); return { id: `${g.id}@${ctx.workspaceId}` }; },
    stop: () => {},
  });
  const p1 = L.resolveSend('sq', logist(), 'ws1');
  const p2 = L.resolveSend('sq', logist(), 'ws1'); // arrives while the first spawn is still in flight
  await new Promise((r) => setImmediate(r));
  release!(); // the first spawn lands, its entry is recorded, only then the second decision runs
  const [a, b] = await Promise.all([p1, p2]);
  assert.equal(a.kind, 'spawn');
  assert.equal(b.kind, 'reuse', 'the second send re-ran its find after the first recorded the entry');
  assert.equal(spawns.length, 1, 'the cold logist spawned once, no double worktree add');
  assert.equal(agentOf(a), agentOf(b));
});
