import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, tab, tmp, uniq, post, DATA } from './helpers.ts';

// A workspace of 6 leads with 14 sub-agents each (90 agents), idle for an hour. Restore resets a running agent to idle, so every lead is folded: Jarvis shows its 6 leads.
async function bigWorkspace(page: any, name: string) {
  const ws = await createWs(page, name);
  expect((await post(page, '/workspaces/archive', { ws })).ok()).toBe(true);
  const cwd = tmp('agent'), old = Date.now() - 3600_000, lines: string[] = [];
  const add = (id: string, parentId: string, i: number) => {
    const agent = { id, name: id, task: 't', cwd, status: 'idle', lastText: '', costUsd: 0, parentId, lead: parentId === 'arbiter' };
    lines.push(JSON.stringify({ type: 'spawned', at: old + i, agent }));
    for (const [k, status] of ['running', 'idle'].entries()) lines.push(JSON.stringify({ type: 'status', at: old + i + k, agentId: id, status }));
  };
  for (let l = 0; l < 6; l++) {
    add(`lead${l}`, 'arbiter', l * 100);
    for (let s = 0; s < 14; s++) add(`sub${l}-${s}`, `lead${l}`, l * 100 + s + 1);
  }
  lines.push(JSON.stringify({ type: 'status', at: Date.now(), agentId: 'sub0-0', status: 'running' })); // restore turns it idle again
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), lines.join('\n') + '\n');
  expect((await post(page, '/workspaces/restore', { id: ws })).ok()).toBe(true);
  return ws;
}

test('switching to a workspace of 90 agents renders the tree once, without fold toggling', async ({ page }, info) => {
  const a = uniq('big'), b = uniq('oth');
  await bigWorkspace(page, a);
  await createWs(page, b);
  await open(page, b);
  await page.evaluate(() => {
    const w = window as any;
    w.m = { layouts: 0, toggles: new Map<Element, number>(), t0: performance.now(), t1: 0 };
    const fit = w.fit; // the last step of every layout that did its work
    w.fit = (...args: any[]) => { w.m.layouts++; return fit(...args); };
    const h = (0, eval)('handlers'), ready = h.ready; // what `ready` itself leaves: later events may lay out too
    h.ready = (e: any) => { ready(e); w.m.shownAtReady = document.querySelectorAll('#nodes .node:not(.folded)').length; };
    const had = new WeakMap<Element, boolean>(); // last seen fold state per node and link
    new MutationObserver((rs) => {
      for (const r of rs) {
        if (r.type === 'childList') r.addedNodes.forEach((n) => { if (n instanceof Element) had.set(n, n.classList.contains('folded')); });
        else { const t = r.target as Element, now = t.classList.contains('folded'); if (had.get(t) !== now) w.m.toggles.set(t, (w.m.toggles.get(t) ?? 0) + 1); had.set(t, now); }
      }
    }).observe(document.getElementById('view')!, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    const poll = () => { if (!(0, eval)('replaying') && document.querySelectorAll('#nodes .node').length >= 90) w.m.t1 = performance.now(); else requestAnimationFrame(poll); };
    w.m.t0 = performance.now();
    requestAnimationFrame(poll);
  });
  await tab(page, a).click();
  await page.waitForFunction('window.m.t1 > 0');
  const r = await page.evaluate(() => {
    const m = (window as any).m;
    return { ms: m.t1 - m.t0, layouts: m.layouts, maxToggles: Math.max(0, ...m.toggles.values()), toggled: m.toggles.size, shown: m.shownAtReady };
  });
  console.log('switch', JSON.stringify(r));
  info.annotations.push({ type: 'switch', description: JSON.stringify(r) });
  expect(r.maxToggles).toBeLessThanOrEqual(1);
  expect(r.shown).toBe(6);
  expect(r.layouts).toBeLessThanOrEqual(5);
});

test('the snapshot carries the current version of a panel, not every version of the log', async ({ page }) => {
  const ws = await createWs(page, uniq('pan'));
  expect((await post(page, '/workspaces/archive', { ws })).ok()).toBe(true);
  const at = Date.now() - 3600_000;
  const panel = (v: number) => JSON.stringify({ type: 'panel', at: at + v, panelId: 'p1', kind: 'unknown-kind', title: 'P', data: { v } });
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), [1, 2, 3, 4, 5].map(panel).join('\n') + '\n');
  expect((await post(page, '/workspaces/restore', { id: ws })).ok()).toBe(true);
  await page.goto('/');
  const sse = await page.evaluate(async (ws) => {
    const r = await fetch(`/events?ws=${ws}`), rd = r.body!.getReader(), dec = new TextDecoder();
    let text = '';
    while (!text.includes('"type":"ready"')) { const { value, done } = await rd.read(); if (done) break; text += dec.decode(value); }
    rd.cancel();
    return text;
  }, ws);
  expect(sse.match(/"type":"panel"/g)?.length).toBe(1);
  expect(sse).toContain('"v":5');
});

test('the snapshot holds the log of Jarvis only: another agent log is fetched when it is opened, with log events of the rest', async ({ page }) => {
  const name = uniq('lazy'), ws = await createWs(page, name);
  expect((await post(page, '/workspaces/archive', { ws })).ok()).toBe(true);
  const cwd = tmp('agent'), at = Date.now() - 3600_000;
  const agent = { id: 'w1', name: 'w1', task: 't', cwd, status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' };
  const lines = [
    { type: 'spawned', at, agent },
    { type: 'text', at: at + 1, agentId: 'w1', text: 'old worker line' },
    { type: 'text', at: at + 2, agentId: 'arbiter', text: 'old arbiter line' },
    { type: 'routed', at: at + 3, from: 'arbiter', to: 'w1', text: 'do it' },
    { type: 'result', at: at + 4, agentId: 'w1', costUsd: 0.5, text: 'x' },
  ].map((e) => JSON.stringify(e));
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), lines.join('\n') + '\n');
  expect((await post(page, '/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  const sse = await page.evaluate(async (ws) => {
    const r = await fetch(`/events?ws=${ws}`), rd = r.body!.getReader(), dec = new TextDecoder();
    let text = '';
    while (!text.includes('"type":"ready"')) { const { value, done } = await rd.read(); if (done) break; text += dec.decode(value); }
    rd.cancel();
    return text;
  }, ws);
  expect(sse).toContain('old arbiter line');
  expect(sse).not.toContain('old worker line');
  expect(sse).toContain('"slim":true');
  await expect(page.locator('#log')).toContainText('old arbiter line');
  await page.evaluate(() => (0, eval)('select')('w1'));
  await expect(page.locator('#log')).toContainText('old worker line');
  await expect(page.locator('#log')).toContainText(/⇐ .*: do it/);
  await expect(page.locator('#log')).toContainText('■ done · $0.500');
});
