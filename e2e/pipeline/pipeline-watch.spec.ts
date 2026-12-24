import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, events, say, tmp, uniq, post, patch, jobRows, panelsOf, jobsWorkspace, fakeRunnerSource, archivePolling, watchRunners, type Page } from '../helpers.ts';
import { writeCollectorConfig, writeRunnersConfig } from '../runners-config-file.ts';

// Watch steps: an item waits on the external status of an id (its ref) in an approved status source; the arbiter, not the server, advances it after the line that carries the suggested verdict.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
const template = (f: string) => resolve(import.meta.dirname, '..', '..', 'templates', 'pipelines', f); // started in place: the files are not touched
const specFile = (name: string, text: string) => { const f = join(tmp('pipewatch'), `${name}.yaml`); writeFileSync(f, text); return f; };
// Runs one tool through the fake SDK as the arbiter and returns its result text (a marker line ends the script).
const caller = (say_: (...l: string[]) => Promise<unknown>, log: () => any[]) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say_(tool(name, input), 'result', `say ${mark}`);
  const texts = () => log().filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
const DONE = new Set(['done', 'skip', 'escalate']);
// The items in flight, with the step each is in, from the pipeline events alone.
const inflight = (log: any[], start: string) => {
  const m = new Map<string, { step: string; agent?: string; ref?: string }>();
  for (const e of log) {
    if (e.type === 'pipeline_item_added') m.set(e.item.id, { step: start, agent: e.agent });
    else if (e.type === 'pipeline_moved') { if (DONE.has(e.to)) m.delete(e.item); else m.set(e.item, { step: e.to, agent: e.agent, ref: e.ref ?? m.get(e.item)?.ref }); }
  }
  return m;
};
const moves = (log: any[], item: string) => log.filter((e) => e.type === 'pipeline_moved' && e.item === item).map((e) => e.to as string);
// Messages the server sent the arbiter (a `[runners]` message with its `[pipeline ..]` line, restart notes).
const system = (log: any[]) => log.filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.from === 'system').map((e) => e.text as string);
// The `[pipeline ..]` line about a ref (several lines can share one message) that suggests a verdict.
const statusRows = (call: ReturnType<typeof caller>) => async () => (JSON.parse(await call('runners_status', {})).rows) as any[];
const lineOf = (log: any[], ref: string) => system(log).flatMap((t) => t.split('\n')).filter((l) => l.includes(`external status of ${JSON.stringify(ref)} is`) && l.includes('Suggested verdict'));

// Plays the arbiter until the pipeline reaches its goal: one turn per round for all items that can move. An agent step is advanced with verified; a watch step only after its line arrived, with the verdict and the ref that line names.
// An agent step in `refFrom` reports a new ref, and the state of that id is set before the move, as a job would have it. A ref that `failing` accepts ends failed.
async function drive(page: Page, ws: string, o: { pid: string; start: string; watch: string[]; refFrom: string[]; src: { set: (id: string, row: object) => void }; failing?: (ref: string) => boolean }) {
  const n = new Map<string, number>();
  for (let round = 0; round < 300; round++) {
    const log = events(ws);
    if (log.some((e) => e.type === 'pipeline_stopped' && e.reason === 'goal')) return round;
    const lines: string[] = [];
    for (const [item, it] of inflight(log, o.start)) {
      if (o.watch.includes(it.step)) {
        const text = lineOf(log, it.ref!)[0];
        if (!text) continue; // the line has not come yet: the server advances nothing, so the item waits
        lines.push(tool('pipeline_advance', { pipeline: o.pid, item, verdict: /verdict: "(\w+)", ref:/.exec(text)![1], ref: it.ref }));
      } else {
        const ref = o.refFrom.includes(it.step) ? `R-${item}-${n.set(item, (n.get(item) ?? 0) + 1).get(item)}` : undefined;
        if (ref) o.src.set(ref, { state: o.failing?.(ref) ? 'failed' : 'done' });
        lines.push(tool('pipeline_advance', { pipeline: o.pid, item, verdict: 'verified', agent: it.agent, ...(ref && { ref }) }));
      }
    }
    if (!lines.length) { await sleep(250); continue; }
    const mark = uniq('mk');
    await say(page, ws, ...lines, `say ${mark}`);
    await expect.poll(() => events(ws).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text === mark)).toBe(true);
  }
  throw new Error(`pipeline ${o.pid} did not reach its goal`);
}

test.afterEach(({ page }) => archivePolling(page));

test('the unmodified benchmark-loop.yaml starts and runs to its goal of 50 with a fake status source, through a failed external status and its fix loop', async ({ page }) => {
  test.setTimeout(300_000);
  const { ws, ...src } = await jobsWorkspace(page, {}, {}, 'bench'); // the name the template's watch step names; the default maxIds (50) must do: finished ids leave room
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_start', { spec: template('benchmark-loop.yaml') })).toContain('started bench');
  const rounds = await drive(page, ws, { pid: 'bench', start: 'start', watch: ['wait'], refFrom: ['start'], src, failing: (ref) => ref === 'R-bench-2-1' });
  const log = events(ws);
  expect(rounds).toBeGreaterThan(3);
  expect(await call('pipeline_status', { pid: 'bench' })).toMatch(/^bench \[done\]: done 50 of 50/);
  expect(log.filter((e) => e.type === 'pipeline_item_added')).toHaveLength(50);
  // the failed external status went through the fix loop and a second external id; the others went straight through
  expect(moves(log, 'bench-2')).toEqual(['wait', 'diagnose', 'fix', 'review', 'start', 'wait', 'collect', 'done']);
  expect(moves(log, 'bench-1')).toEqual(['wait', 'collect', 'done']);
  expect(lineOf(log, 'R-bench-2-1')[0]).toContain('Suggested verdict failed');
  expect(lineOf(log, 'R-bench-2-1')[0]).toContain('pipeline_advance(pipeline: "bench", item: "bench-2", verdict: "failed", ref: "R-bench-2-1")');
  expect(lineOf(log, 'R-bench-1-1')[0]).toContain('pipeline_advance(pipeline: "bench", item: "bench-1", verdict: "verified", ref: "R-bench-1-1")');
  expect(events(ws).filter((e) => e.type === 'spawned' && e.agent.name === 'reporter' && e.agent.task.includes('R-bench-1-1'))).toHaveLength(1); // {{ref}} reached the next step's prompt
  // the watched ids are the pipeline's own rows: none in the jobs panel, all final in runners_status
  expect(await jobRows(page, ws)).toEqual([]);
  const rows = (await statusRows(call)()).filter((r) => r.source === 'bench');
  expect(rows).toHaveLength(51);
  expect(rows.filter((r) => r.state === 'failed').map((r) => r.id)).toEqual(['R-bench-2-1']);
});

test('the unmodified module-migration.yaml starts and runs to its goal with a fake status source named ci, through a failed external status and a fix', async ({ page }) => {
  test.setTimeout(120_000);
  const { ws, ...src } = await jobsWorkspace(page, {}, {}, 'ci');
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_start', { spec: template('module-migration.yaml') })).toContain('started migrate');
  await drive(page, ws, { pid: 'migrate', start: 'migrate', watch: ['ci'], refFrom: ['migrate', 'fix'], src, failing: (ref) => ref === 'R-billing-1' });
  const log = events(ws);
  expect(await call('pipeline_status', { pid: 'migrate' })).toMatch(/^migrate \[done\]: done 3 of all/);
  expect(moves(log, 'auth')).toEqual(['ci', 'review', 'done']);
  expect(moves(log, 'billing')).toEqual(['ci', 'fix', 'ci', 'review', 'done']); // ci failed: fix, then a new ci id
  expect(lineOf(log, 'R-billing-1')[0]).toContain('verdict: "failed", ref: "R-billing-1")');
  expect(lineOf(log, 'R-billing-2')[0]).toContain('verdict: "verified", ref: "R-billing-2")');
  expect(log.filter((e) => e.type === 'pipeline_item_added')).toHaveLength(3);
});

test('an external status that changes while the item waits: the line carries the mapped verdict even with notify failed, nothing advances by itself, a wrong ref is refused', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page, { notify: 'failed' }); // notify failed alone would hide a done status
  const spec = `pipeline: ext
version: 2
source: {kind: list, items: [{id: x1, title: one}, {id: x2, title: two}, {id: x3, title: three}]}
goal: {done: all}
pool: 3
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started {{item.id}}
    on: {verified: wait, failed: escalate}
  wait:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: escalate}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  expect(await call('pipeline_start', { spec: specFile('ext', spec) })).toContain('started ext');
  const agent = (item: string) => inflight(events(ws), 'go').get(item)!.agent;
  const advance = (item: string, extra: object) => call('pipeline_advance', { pipeline: 'ext', item, ...extra });
  // no ref when entering a watch step: refused, the item stays in step go
  expect(await advance('x3', { verdict: 'verified', agent: agent('x3') })).toMatch(/step wait waits on an external status: pass ref/);
  expect(inflight(events(ws), 'go').get('x3')!.step).toBe('go');
  src.set('a1', { state: 'running' }); src.set('a2', { state: 'running' });
  expect(await advance('x1', { verdict: 'verified', agent: agent('x1'), ref: 'a1' })).toMatch(/^ok: x1 go -> wait\n/);
  expect(await advance('x2', { verdict: 'verified', agent: agent('x2'), ref: 'a2' })).toMatch(/^ok: x2 go -> wait\n/);
  expect(await advance('x3', { verdict: 'verified', agent: agent('x3'), ref: 'a1' })).toMatch(/ref "a1" belongs to item x1 of pipeline ext/); // one id, one item
  // the ids are the pipeline's own rows, labelled with the item: they ride the pipeline panel payload, and the jobs panel holds none of them
  await expect.poll(async () => (await panelsOf(page, ws)).filter((p) => p.panelId === 'pipeline:ext').flatMap((p) => p.data.items.filter((i: any) => i.run).map((i: any) => `${i.run.ref}:${i.run.row?.state}:${i.run.row?.watchLabel}`)).sort()).toEqual(['a1:running:one', 'a2:running:two']);
  expect((await jobRows(page, ws)).filter((r) => r.source === src.name)).toEqual([]);
  // a wrong or a missing ref, from a status of another id, moves nothing
  expect(await advance('x1', { verdict: 'verified', ref: 'a2' })).toMatch(/ref "a2" is not bound to item x1 \(bound: "a1"\)/);
  expect(await advance('x1', { verdict: 'verified' })).toMatch(/ref is required: item x1 waits on external id "a1" \(step wait\)/);
  // the id finishes: the arbiter gets the line with the suggested verdict and the exact call
  src.set('a1', { state: 'done' });
  await expect.poll(() => lineOf(events(ws), 'a1')).toHaveLength(1);
  const [text] = lineOf(events(ws), 'a1');
  expect(system(events(ws)).find((t) => t.includes(text))).toContain('[runners] Status from runner source'); // the line follows the plain status message
  expect(text).toContain(`[pipeline ext] "x1" step wait: external status of "a1" is "done". Suggested verdict verified (done is verified, failed or stopped is failed)`);
  expect(text).toContain('confirm with pipeline_advance(pipeline: "ext", item: "x1", verdict: "verified", ref: "a1").');
  // nothing advances by itself, however many polls pass
  await sleep(3500);
  expect(moves(events(ws), 'x1')).toEqual(['wait']);
  expect(await call('pipeline_status', { pid: 'ext' })).toMatch(/\| x1 \| wait \| 1\/2 \| running/);
  expect(await advance('x1', { verdict: 'verified', ref: 'a1' })).toContain('x1 wait -> done');
  // a failed status gives the failed verdict, which the arbiter confirms (this spec escalates it)
  src.set('a2', { state: 'failed', error: 'it broke' });
  await expect.poll(() => lineOf(events(ws), 'a2')).toHaveLength(1);
  expect(lineOf(events(ws), 'a2')[0]).toContain('Suggested verdict failed');
  expect(lineOf(events(ws), 'a2')[0]).toContain('verdict: "failed", ref: "a2")');
  expect(await advance('x2', { verdict: 'failed', ref: 'a2' })).toContain('ESCALATE: x2 wait');
  expect(lineOf(events(ws), 'a1')).toHaveLength(1); // one line per final status
});

test('a done item is rerun with rerun: true: the prompt names the earlier ref, the old ref is refused at the watch step and a new one is taken', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const spec = `pipeline: rer
version: 2
source: {kind: list, items: [{id: r1, title: one}, {id: r2, title: two}]}
goal: {done: all}
pool: 2
start: go
steps:
  go:
    agent: {name: relauncher, role: coder}
    workdir: none
    prompt: say started {{item.id}} rerun {{rerun}} prev {{prev_refs}}
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: escalate}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  await call('pipeline_start', { spec: specFile('rer', spec) });
  const agent = () => inflight(events(ws), 'go').get('r1')!.agent;
  const advance = (extra: object) => call('pipeline_advance', { pipeline: 'rer', item: 'r1', ...extra });
  src.set('b1', { state: 'done' });
  expect(await advance({ verdict: 'verified', agent: agent(), ref: 'b1' })).toMatch(/^ok: r1 go -> wait\n/);
  expect(await advance({ verdict: 'verified', ref: 'b1' })).toContain('r1 wait -> done');
  expect(await advance({ resolve: 'step:go' })).toContain('item r1 is done: pass rerun: true');
  expect(await advance({ resolve: 'step:go', rerun: true })).toMatch(/^ok: r1 wait -> go, agent /);
  const tasks = events(ws).filter((e) => e.type === 'spawned' && e.agent.name === 'relauncher' && e.agent.task.includes('"r1"')).map((e) => e.agent.task as string);
  expect(tasks).toEqual(['say started "r1" rerun 0 prev none', 'say started "r1" rerun 1 prev b1']);
  expect(await advance({ verdict: 'verified', agent: agent(), ref: 'b1' })).toContain('ref "b1" is a previous run of item r1; a rerun must report a new id');
  src.set('b2', { state: 'running' });
  expect(await advance({ verdict: 'verified', agent: agent(), ref: 'b2' })).toMatch(/^ok: r1 go -> wait\n/);
  expect(await call('pipeline_status', { pid: 'rer' })).toMatch(/\| r1 \| wait \| 1\/2 \| running, rerun 1 \| prev: b1 \|/);
});

test('a status that is final when the watch starts still reaches the arbiter', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const spec = `pipeline: early
version: 2
source: {kind: list, items: [{id: e1, title: one}]}
goal: {done: all}
pool: 1
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: escalate}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  await call('pipeline_start', { spec: specFile('early', spec) });
  src.set('already', { state: 'failed' });
  await call('pipeline_advance', { pipeline: 'early', item: 'e1', verdict: 'verified', ref: 'already', agent: inflight(events(ws), 'go').get('e1')!.agent });
  await expect.poll(() => lineOf(events(ws), 'already')).toHaveLength(1);
  expect(lineOf(events(ws), 'already')[0]).toContain('Suggested verdict failed');
});

test('an arbiter: false watch step owns its id: non-final and clean final statuses wake nobody, the item moves itself, the jobs row shows the final state', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const spec = `pipeline: quiet
version: 2
source: {kind: list, items: [{id: q1, title: one}]}
goal: {done: all}
pool: 1
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${src.name}
    arbiter: false
    on: {verified: done}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  src.set('Q-1', { state: 'running' });
  expect(await call('pipeline_start', { spec: specFile('quiet', spec) })).toContain('started quiet');
  expect(await call('pipeline_advance', { pipeline: 'quiet', item: 'q1', verdict: 'verified', ref: 'Q-1', agent: inflight(events(ws), 'go').get('q1')!.agent })).toMatch(/^ok: q1 go -> wait\n/);
  src.set('Q-1', { state: 'waiting' }); // a non-final change while the item waits
  await sleep(2500); // more than one poll round
  expect(system(events(ws))).toEqual([]); // no model turn for pipeline-owned news
  expect(moves(events(ws), 'q1')).toEqual(['wait']);
  src.set('Q-1', { state: 'done' }); // the final the server applies itself
  await expect.poll(() => moves(events(ws), 'q1')).toEqual(['wait', 'done']);
  await sleep(2500); // however many more polls pass
  expect(system(events(ws))).toEqual([]); // never a wake
  expect(events(ws).some((e) => e.type === 'pipeline_advanced' && e.source === 'auto' && e.item === 'q1' && e.step === 'wait' && e.to === 'done' && e.agent === undefined)).toBe(true);
  expect((await statusRows(call)()).filter((r) => r.source === src.name).map((r) => `${r.id}:${r.state}`)).toEqual(['Q-1:done']); // the pipeline's own row keeps showing
  expect(await jobRows(page, ws)).toEqual([]); // and the jobs panel holds none of it
  expect(await call('pipeline_status', { pid: 'quiet' })).toMatch(/^quiet \[done\]: done 1 of all/);
});

test('a batch with a pipeline-owned id and the arbiter\'s own watched ids: one wake per round that lists only the arbiter\'s rows', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const spec = `pipeline: mix
version: 2
source: {kind: list, items: [{id: x1, title: one}]}
goal: {done: all}
pool: 1
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${src.name}
    arbiter: false
    on: {verified: done}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  src.set('A-1', { state: 'running' }); src.set('A-2', { state: 'running' }); src.set('P-1', { state: 'running' });
  expect(await call('pipeline_start', { spec: specFile('mix', spec) })).toContain('started mix');
  expect(await watchRunners(page, ws, src.name, ['A-1', 'A-2'], { 'A-1': 'mine one', 'A-2': 'mine two' })).toContain('A-1');
  expect(await call('pipeline_advance', { pipeline: 'mix', item: 'x1', verdict: 'verified', ref: 'P-1', agent: inflight(events(ws), 'go').get('x1')!.agent })).toMatch(/^ok: x1 go -> wait\n/);
  await sleep(2500); // both rows are past their first poll
  expect(system(events(ws))).toEqual([]);
  // one round part carries both changes: the arbiter's row wakes, the pipeline-owned one does not
  src.set('A-1', { state: 'done' });
  src.set('P-1', { state: 'done' });
  await expect.poll(() => system(events(ws)).length, { timeout: 5000 }).toBe(1);
  await sleep(1500); // a later poll round adds nothing
  const batch = system(events(ws));
  expect(batch).toHaveLength(1);
  expect(batch[0]).toContain('[runners] Status from runner source');
  expect(batch[0]).toContain('A-1');
  expect(batch[0]).not.toContain('P-1'); // the pipeline-owned row is not the arbiter's news
  expect(batch[0]).not.toContain('[pipeline'); // no pipeline line, the item moved itself
  expect(moves(events(ws), 'x1')).toEqual(['wait', 'done']);
  expect(events(ws).some((e) => e.type === 'pipeline_advanced' && e.source === 'auto' && e.item === 'x1')).toBe(true);
  // the arbiter's own second id changes on its own: exactly one more wake
  src.set('A-2', { state: 'failed', error: 'it broke' });
  await expect.poll(() => system(events(ws)).length, { timeout: 5000 }).toBe(2);
  await sleep(1500);
  expect(system(events(ws))).toHaveLength(2);
  expect(system(events(ws))[1]).toContain('A-2');
  expect(system(events(ws))[1]).toContain('failed');
  expect(system(events(ws))[1]).not.toContain('[pipeline');
});

test('a waiting watch step puts no row in the jobs panel: the jobs refresh polls nothing of the pipeline and advances nothing, the item moves on the pipeline own poll only', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const spec = `pipeline: own
version: 2
source: {kind: list, items: [{id: o1, title: one}]}
goal: {done: all}
pool: 1
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${src.name}
    arbiter: false
    on: {verified: done}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  src.set('W-1', { state: 'running' });
  await watchRunners(page, ws, src.name, ['mine']); // a row of the arbiter own, so the Jobs panel and its refresh button exist
  expect(await call('pipeline_start', { spec: specFile('own', spec) })).toContain('started own');
  expect(await call('pipeline_advance', { pipeline: 'own', item: 'o1', verdict: 'verified', ref: 'W-1', agent: inflight(events(ws), 'go').get('o1')!.agent })).toMatch(/^ok: o1 go -> wait\n/);
  await sleep(1500); // the pipeline own poller has seen W-1 running; nothing advanced
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['mine']); // the jobs payload holds no pipeline-owned row
  expect(moves(events(ws), 'o1')).toEqual(['wait']);
  // the jobs refresh forces a round of every row the panel holds: the one user row, nothing of the pipeline, and the item does not move
  expect((await post(page, '/api/panels/action', { ws, panelId: 'jobs', action: 'refresh' })).ok()).toBe(true);
  await sleep(1200); // a poll round of the pipeline runs in this window too: still nothing
  expect(moves(events(ws), 'o1')).toEqual(['wait']);
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['mine']);
  // the item moves only on the pipeline own poll, when the status turns final
  src.set('W-1', { state: 'done' });
  await expect.poll(() => moves(events(ws), 'o1')).toEqual(['wait', 'done']);
  expect(events(ws).some((e) => e.type === 'pipeline_advanced' && e.source === 'auto' && e.item === 'o1')).toBe(true);
  expect(system(events(ws)).filter((t) => t.startsWith('[runners]'))).toEqual([]); // arbiter: false: no wake ever, also not from the refresh
  expect((await jobRows(page, ws)).map((r) => r.id)).toEqual(['mine']); // still nothing of the pipeline
});

test('an escalated item no longer owns its ref: a change of the ref still wakes the arbiter', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const spec = `pipeline: esc
version: 2
source: {kind: list, items: [{id: e1, title: one}]}
goal: {done: all}
pool: 1
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${src.name}
    on: {verified: done, failed: escalate}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  src.set('E-1', { state: 'running' });
  expect(await call('pipeline_start', { spec: specFile('esc', spec) })).toContain('started esc');
  expect(await call('pipeline_advance', { pipeline: 'esc', item: 'e1', verdict: 'verified', ref: 'E-1', agent: inflight(events(ws), 'go').get('e1')!.agent })).toMatch(/^ok: e1 go -> wait\n/);
  await sleep(1500); // the row is past its first poll: a change of E-1 would be a change, not a first state
  expect(system(events(ws))).toEqual([]);
  // the arbiter escalates the item while the run is still going: the ref is pipeline work no more
  expect(await call('pipeline_advance', { pipeline: 'esc', item: 'e1', verdict: 'failed', ref: 'E-1' })).toContain('ESCALATE: e1 wait');
  src.set('E-1', { state: 'done' });
  await expect.poll(() => system(events(ws)).length, { timeout: 5000 }).toBe(1);
  expect(system(events(ws))[0]).toContain('[runners]');
  expect(system(events(ws))[0]).toContain('E-1');
  expect(system(events(ws))[0]).not.toContain('Suggested verdict'); // no item waits on it: no pipeline line, but the wake happens
  expect(moves(events(ws), 'e1')).toEqual(['wait', 'escalate']);
});

test('a status source that is not approved or not enabled for the workspace is refused with a clear message, at start and at the move into the watch step', async ({ page }) => {
  const draft = fakeRunnerSource(); // placed, not approved
  const other = fakeRunnerSource();
  await other.approve(page);
  const ws = await createWs(page, uniq('pipesrc'));
  const spec = (name: string) => specFile('gated', `pipeline: gated
version: 2
source: {kind: list, items: [{id: g1, title: one}]}
goal: {done: all}
pool: 1
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${name}
    on: {verified: done}
`);
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  const text = (n: string) => new RegExp(`step "wait" waits on status source "${n}", which cannot be used here: `);
  // not approved
  expect(await call('pipeline_start', { spec: spec(draft.name) })).toMatch(new RegExp(`${text(draft.name).source}.*not approved`));
  expect(events(ws).filter((e) => e.type === 'pipeline_started')).toHaveLength(0); // nothing started
  // approved, but this workspace enables another source only
  await draft.approve(page);
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [other.name] })).ok()).toBe(true);
  expect(await call('pipeline_start', { spec: spec(draft.name) })).toMatch(new RegExp(`${text(draft.name).source}runner source ${draft.name} is not enabled for this workspace`));
  expect(events(ws).filter((e) => e.type === 'pipeline_started')).toHaveLength(0);
  // an unknown source
  expect(await call('pipeline_start', { spec: spec('no-such-source') })).toMatch(text('no-such-source'));
  // enabled: it starts
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [draft.name] })).ok()).toBe(true);
  expect(await call('pipeline_start', { spec: spec(draft.name) })).toContain('started gated');
  // the user disables it afterwards: the move into the watch step is refused and the item stays where it is
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [other.name] })).ok()).toBe(true);
  const agent = inflight(events(ws), 'go').get('g1')!.agent;
  expect(await call('pipeline_advance', { pipeline: 'gated', item: 'g1', verdict: 'verified', ref: 'r1', agent })).toMatch(new RegExp(`step wait: status source ${draft.name} refused "r1": runner source ${draft.name} is not enabled for this workspace`));
  expect(inflight(events(ws), 'go').get('g1')!.step).toBe('go');
  expect(moves(events(ws), 'g1')).toEqual([]);
  // an id the source does not accept is refused too
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [draft.name] })).ok()).toBe(true);
  expect(await call('pipeline_advance', { pipeline: 'gated', item: 'g1', verdict: 'verified', ref: 'bad id', agent })).toMatch(/refused "bad id": id not accepted by runner source/);
  expect(moves(events(ws), 'g1')).toEqual([]);
});

test('a pipeline without watch steps starts no polling and puts only its own rows in the jobs panel, even with an approved status source', async ({ page }) => {
  const { ws, ...src } = await jobsWorkspace(page);
  const spec = `pipeline: plain
version: 2
source: {kind: list, items: [{id: p1, title: one}, {id: p2, title: two}]}
goal: {done: all}
pool: 2
start: go
steps:
  go:
    agent: {name: worker, role: coder}
    workdir: none
    prompt: say work
    on: {verified: done}
`;
  const call = caller((...l) => say(page, ws, ...l), () => events(ws));
  await call('pipeline_start', { spec: specFile('plain', spec) });
  src.set('unrelated', { state: 'running' });
  for (const item of ['p1', 'p2']) await call('pipeline_advance', { pipeline: 'plain', item, verdict: 'verified', agent: inflight(events(ws), 'go').get(item)!.agent });
  expect(await call('pipeline_status', { pid: 'plain' })).toMatch(/^plain \[done\]/);
  await sleep(2500); // a poll timer would have run by now
  const rows = await jobRows(page, ws);
  expect(rows).toEqual([]); // the jobs panel holds no row: nothing was watched or polled, and a pipeline has its own panel
  expect(system(events(ws)).filter((t) => t.startsWith('[runners]'))).toEqual([]);
});

// A restart needs a server of its own.
const PORT = MAIN_PORT + 1300, URL = `http://127.0.0.1:${PORT}`;
test.describe('restart', () => {
  const data = tmp('pipe-watch-restart'), sources = tmp('pipe-watch-sources');
  let server: ChildProcess | undefined;
  const start = async () => {
    writeRunnersConfig(data, sources);
    writeCollectorConfig(data, join(data, 'collector-sources'));
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  };
  const stop = async () => { if (!server || server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  test.afterEach(stop);
  test.use({ baseURL: URL });
  const rpc = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const mk = async (name: string) => { const ws = (await (await rpc('/api/workspaces', { name: uniq(name) })).json()).id as string; return { ws, log: (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)) }; };

  test('a repeated item id from the intake agent is refused after a restart too, and a new one is taken', async () => {
    await start();
    const { ws, log } = await mk('pipedup');
    const call = caller((...l) => rpc('/api/say', { ws, text: l.join('\n') }), log);
    const intake = () => ([...log()].reverse().find((e) => e.type === 'pipeline_source' && e.agent))?.agent as string;
    const spec = specFile('dup', `pipeline: dup
version: 2
source:
  kind: agent
  agent: {name: intake, role: coder}
  prompt: |
    sleep 600000
    say fetch {{seen}}
goal: {done: all}
pool: 2
start: go
steps:
  go:
    agent: {name: worker, role: coder}
    workdir: none
    prompt: say work
    on: {verified: done}
`);
    await call('pipeline_start', { spec });
    await expect.poll(intake).toBeTruthy();
    expect(await call('pipeline_advance', { pipeline: 'dup', item: '@source', verdict: 'verified', agent: intake(), new_item: { id: 'T-1', title: 'one' } })).toContain('item T-1 added');
    await expect.poll(() => log().filter((e) => e.type === 'pipeline_source' && e.agent).length).toBe(2); // the next fetch started
    const before = log().filter((e) => e.type === 'pipeline_item_added').length;
    await stop();
    await start();
    const fetching = intake();
    await expect.poll(() => log().some((e) => e.type === 'routed' && e.from === 'system' && e.text.includes(`intake agent ${fetching} interrupted by a restart`))).toBe(true);
    expect(await call('pipeline_advance', { pipeline: 'dup', item: '@source', verdict: 'verified', agent: fetching, new_item: { id: 'T-1', title: 'again' } })).toMatch(/item "T-1" already exists in pipeline dup/);
    expect(log().filter((e) => e.type === 'pipeline_item_added')).toHaveLength(before);
    expect(await call('pipeline_advance', { pipeline: 'dup', item: '@source', verdict: 'verified', agent: fetching, new_item: { id: 'T-2', title: 'two' } })).toContain('item T-2 added');
  });

  test('after a restart an item waiting on an external id is not forgotten: a status that became final before or during the restart reaches the arbiter, and the move still needs the ref', async () => {
    const draft = fakeRunnerSource({}, sources);
    await start();
    const info = (await (await fetch(`${URL}/api/runner-sources`)).json()).runnerSources.find((x: any) => x.name === draft.name);
    expect((await rpc('/api/runner-sources/approve', { name: draft.name, hash: info.hash })).ok).toBe(true);
    const { ws, log } = await mk('pipewrest');
    const call = caller((...l) => rpc('/api/say', { ws, text: l.join('\n') }), log);
    const spec = specFile('wr', `pipeline: wr
version: 2
source: {kind: list, items: [{id: w1, title: one}, {id: w2, title: two}]}
goal: {done: all}
pool: 2
start: go
steps:
  go:
    agent: {name: starter, role: coder}
    workdir: none
    prompt: say started
    on: {verified: wait}
  wait:
    kind: watch
    status_source: ${draft.name}
    on: {verified: done, failed: escalate}
`);
    await call('pipeline_start', { spec });
    draft.set('d1', { state: 'running' }); draft.set('d2', { state: 'running' });
    for (const [item, ref] of [['w1', 'd1'], ['w2', 'd2']]) await call('pipeline_advance', { pipeline: 'wr', item, verdict: 'verified', ref, agent: inflight(log(), 'go').get(item)!.agent });
    draft.set('d1', { state: 'done' }); // final, and told to the arbiter, who has not moved the item yet
    await expect.poll(() => lineOf(log(), 'd1')).toHaveLength(1);
    await stop();
    draft.set('d2', { state: 'failed' }); // becomes final while the server is down
    await start();
    await expect.poll(() => lineOf(log(), 'd1').length + lineOf(log(), 'd2').length, { timeout: 20_000 }).toBe(3); // d1 again, from the note after the restart, and d2 from the first poll
    expect(lineOf(log(), 'd2')[0]).toContain('Suggested verdict failed');
    expect(moves(log(), 'w1')).toEqual(['wait']); // nothing moved by itself
    expect(await call('pipeline_advance', { pipeline: 'wr', item: 'w1', verdict: 'verified', ref: 'd2' })).toMatch(/ref "d2" is not bound to item w1 \(bound: "d1"\)/);
    expect(await call('pipeline_advance', { pipeline: 'wr', item: 'w1', verdict: 'verified', ref: 'd1' })).toContain('w1 wait -> done');
    expect(await call('pipeline_advance', { pipeline: 'wr', item: 'w2', verdict: 'failed', ref: 'd2' })).toContain('ESCALATE: w2 wait');
  });
});
