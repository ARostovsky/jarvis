// host_load: every agent has the tool and it is pre-approved; the seeded host-metrics sample and every status path
// (missing, ok, hold, bad, stale, disabled, unapproved) come back with a null verdict unless the status is ok.
import { test, expect, say, events, createWs, open, uniq, fakeMetricCollector, metricsCleanup, patch, COLLECTOR_SOURCES_DIR } from '../helpers.ts';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test.afterEach(({ page }) => metricsCleanup(page));

test('a depth-1 worker has host_load in its jarvis tools and pre-approved in allowedTools', async ({ page }) => {
  const name = uniq('hlw'), ws = await createWs(page, name);
  await open(page, name);
  const task = ['option allowedTools', 'tool mcp__jarvis__host_load {}', 'result', 'say done'].join('\n');
  expect((await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'helper', task })}`)).ok()).toBe(true);
  const spawned = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent;
  await expect.poll(() => spawned()?.id).toBeTruthy();
  const id = spawned()!.id;
  await expect.poll(() => events(ws).find((e) => e.type === 'routed' && e.from === id)?.text, { timeout: 15_000 }).toBeTruthy(); // the finish line: the header only, the body behind the unfold
  const said = events(ws).filter((e) => e.type === 'text' && e.agentId === id).map((e) => e.text as string).join('\n');
  expect(said).toContain('mcp__jarvis__host_load'); // in the allowedTools the worker dumped
  expect(said).toContain('"status": "missing"'); // no host-metrics collector exists: the tool still answers
  expect(said).not.toContain('metric_collector_status'); // the arbiter-only collector tools stay out
});

test('host_load returns the seeded sample and every status path with a null verdict', async ({ page }) => {
  const name = uniq('hls'), ws = await createWs(page, name);
  await open(page, name);
  // One call per message: the result of this turn is the result event after it whose text carries the tool's JSON
  // (an approval note in between ends with an empty result, which the filter skips).
  const results = () => events(ws).filter((e) => e.type === 'result');
  const loadOnce = async (): Promise<any> => {
    const before = results().length;
    expect((await say(page, ws, 'tool mcp__jarvis__host_load {}\nresult')).ok()).toBe(true);
    const answer = () => results().slice(before).findLast((e) => typeof e.text === 'string' && e.text.includes('"status"'))?.text;
    await expect.poll(answer, { timeout: 10_000 }).toBeTruthy();
    return JSON.parse(answer()!);
  };
  const until = async (f: (r: any) => boolean, timeout = 20_000) => {
    for (const t0 = Date.now();;) { const r = await loadOnce(); if (f(r)) return r; if (Date.now() - t0 > timeout) throw new Error(`host_load never satisfied, last: ${JSON.stringify(r)}`); await page.waitForTimeout(300); }
  };

  expect(await until((r) => r.status === 'missing')).toEqual({ verdict: null, values: null, ageS: null, status: 'missing' }); // no folder yet
  const src = fakeMetricCollector({}, COLLECTOR_SOURCES_DIR, 'host-metrics');
  src.set([{ id: 'load1', label: 'Load 1m', value: 2.3 }, { id: 'ramUsedPct', label: 'RAM used', value: 54, unit: '%' }, { id: 'diskFreePct', label: 'Disk free', value: 21 }]);
  await src.approve(page);
  const good = await until((r) => r.status === 'ok'); // the hub polls the approved collector
  expect(good.verdict).toBe('ok');
  expect(good.values).toEqual({ load1: 2.3, ramUsedPct: 54, diskFreePct: 21 });
  expect(typeof good.ageS).toBe('number');

  src.set([{ id: 'load1', label: 'Load 1m', value: 9, state: 'warn' }]);
  expect((await until((r) => r.verdict === 'hold')).values).toEqual({ load1: 9 }); // a warn metric maps to hold
  src.set([{ id: 'load1', label: 'Load 1m', value: 99, state: 'bad' }]);
  expect((await until((r) => r.verdict === 'bad')).values).toEqual({ load1: 99 }); // a bad metric maps to bad

  src.mode('exit'); // the polls fail: no good sample within the hub's stale window (3 x pollS)
  expect(await until((r) => r.status === 'stale')).toEqual({ verdict: null, values: null, ageS: null, status: 'stale' });

  expect((await patch(page, '/api/metric-collectors/settings', { name: 'host-metrics', globalEnabled: false })).ok()).toBe(true); // the Runs choice Nowhere
  expect(await loadOnce()).toEqual({ verdict: null, values: null, ageS: null, status: 'disabled' });

  appendFileSync(join(src.dir, 'fake.ts'), '// changed\n'); // the program script changed since approval: it needs the user's approval again (a manifest edit would not)
  expect((await loadOnce()).status).toBe('unapproved');
});
