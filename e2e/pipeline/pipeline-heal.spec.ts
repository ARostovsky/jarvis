import { test, expect, createWs, events, open, uniq, archivePolling } from '../helpers.ts';
import { caller, agentOf, line, specFile } from './panel-support.ts';

// Auto-heal: an escalate.rules entry with to: step:<name> answers the step's own escalation server-side. The four
// cases in one flow: a matched SIGNATURE reruns the item with no arbiter turn and no open escalation, an unmatched
// one escalates as before, an open escalation at the open_escalations cap does not block a heal, and the fourth
// consecutive failure of the same class escalates and pauses the pipeline for a human.
test.afterEach(({ page }) => archivePolling(page));
test('auto-heal end to end: matched signatures rerun the item, unmatched ones escalate, the cap never blocks a heal, and three heals trip the pause', async ({ page }) => {
  const name = uniq('heal'), ws = await createWs(page, name), pid = 'hea' + name.slice(5, 10);
  const spec = specFile(pid, `pipeline: ${pid}
version: 2
escalate:
  to: arbiter
  open_escalations: 1
  rules:
    - {signature: "oom-*", to: step:work}
source: {kind: list, items: [{id: i1, title: One}, {id: i2, title: Two}]}
goal: {done: all}
pool: 2
start: work
steps:
  work:
    agent: {name: ${pid}w, role: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, failed: escalate}
`);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec })).toContain(`started ${pid}`);
  const a1 = agentOf(ws, 'i1')!;
  expect(a1).toBeTruthy();
  const escLines = () => events(ws).filter((e) => e.type === 'text' && (e as { notice?: boolean }).notice && typeof e.text === 'string' && e.text.includes('ESCALATE')).map((e) => e.text as string); // the chat notices, never the arbiter echoing a tool result
  // a matched signature heals: the item reruns its step with a fresh agent, no ESCALATE line anywhere
  const r1 = await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'failed', agent: a1, signature: 'oom-eviction' });
  expect(r1).toContain('auto-healed: signature "oom-eviction"');
  expect(r1).not.toContain('ESCALATE');
  expect(agentOf(ws, 'i1')).not.toBe(a1); // a fresh agent works the rerun
  expect(events(ws).some((e) => e.type === 'pipeline_moved' && e.item === 'i1' && e.heal)).toBe(true); // the event log shows the heal
  expect(escLines()).toEqual([]); // no chat line: no arbiter turn was spent answering anything
  await expect(line(page, pid, 'i1')).toContainText('healed 1'); // the panel shows the heal count
  // an unmatched signature escalates exactly as today, and its open escalation sits at the cap (open_escalations: 1)
  const r2 = await call('pipeline_advance', { pipeline: pid, item: 'i2', verdict: 'failed', agent: agentOf(ws, 'i2'), signature: 'netrc-missing' });
  expect(r2).toContain('ESCALATE: i2 work step work verdict failed: no transition');
  expect(escLines()).toHaveLength(1);
  // the cap does not block the heals of i1: two more reruns, each with the agent the last heal bound
  for (let n = 2; n <= 3; n++) expect(await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'failed', agent: agentOf(ws, 'i1'), signature: 'oom-eviction' })).toContain(`(auto-heal ${n})`);
  await expect(line(page, pid, 'i1')).toContainText('healed 3');
  expect(escLines()).toHaveLength(1); // three heals, still no escalation line of i1 anywhere
  // the fourth consecutive failure of the same class is not healed: the item escalates and the pipeline pauses
  const r4 = await call('pipeline_advance', { pipeline: pid, item: 'i1', verdict: 'failed', agent: agentOf(ws, 'i1'), signature: 'oom-eviction' });
  expect(r4).toContain('ESCALATE: Paused after 3 auto-heals of item i1 failed the same way: oom-eviction; no new items until you resume');
  expect(events(ws).some((e) => e.type === 'pipeline_stopped' && e.note === 'Paused after 3 auto-heals of item i1 failed the same way: oom-eviction')).toBe(true);
  expect(escLines()).toHaveLength(2); // the pause wants a human, and nothing lifts it by itself
  await expect(line(page, pid, 'i1')).toHaveAttribute('data-state', 'escalated'); // it stays for a human
});
