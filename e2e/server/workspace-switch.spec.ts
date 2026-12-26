import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, tab, tmp, uniq, post, say, DATA } from '../helpers.ts';

// A workspace of 6 leads with 14 sub-agents each (90 agents), idle for an hour. Restore resets a running agent to idle, so every lead is folded: the five hour-idle leads sit long-stopped behind the core's gray handle, the one lead with the fresh sub stays on the ring.
async function bigWorkspace(page: any, name: string) {
  const ws = await createWs(page, name);
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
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
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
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
  expect(r.shown).toBe(1); // the fresh lead alone: the hour-idle ones are gray-pooled behind the core's gray handle
  expect(r.layouts).toBeLessThanOrEqual(5);
});

test('the snapshot carries the current version of a panel, not every version of the log', async ({ page }) => {
  const ws = await createWs(page, uniq('pan'));
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const at = Date.now() - 3600_000;
  const panel = (v: number) => JSON.stringify({ type: 'panel', at: at + v, panelId: 'p1', kind: 'unknown-kind', title: 'P', data: { v } });
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), [1, 2, 3, 4, 5].map(panel).join('\n') + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await page.goto('/');
  const sse = await page.evaluate(async (ws) => {
    const r = await fetch(`/api/events?ws=${ws}`), rd = r.body!.getReader(), dec = new TextDecoder();
    let text = '';
    while (!text.includes('"type":"ready"')) { const { value, done } = await rd.read(); if (done) break; text += dec.decode(value); }
    rd.cancel();
    return text;
  }, ws);
  expect(sse.match(/"panelId":"p1"/g)?.length).toBe(1); // one replayed panel of the log, next to the always-published Metrics stub
  expect(sse).toContain('"v":5');
});

test('the snapshot is one state batch and no log line: the chat tail is a bounded fetch, another agent log is fetched when it is opened', async ({ page }) => {
  const name = uniq('lazy'), ws = await createWs(page, name);
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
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
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  const sse = await page.evaluate(async (ws) => {
    const r = await fetch(`/api/events?ws=${ws}`), rd = r.body!.getReader(), dec = new TextDecoder();
    let text = '';
    while (!text.includes('"type":"ready"')) { const { value, done } = await rd.read(); if (done) break; text += dec.decode(value); }
    rd.cancel();
    return text;
  }, ws);
  expect(sse).toContain('"type":"state"'); // the whole snapshot: one batch, its size the graph, not the history
  expect(sse).toContain('"agents":'); // the current agents with their state
  expect(sse).not.toContain('old arbiter line'); // no log line rides in it
  expect(sse).not.toContain('old worker line');
  expect(sse).not.toContain('"slim":true'); // the slim markers are agent fields now
  await expect(page.locator('#log')).toContainText('old arbiter line'); // the chat tail: the bounded agent-log fetch
  await page.evaluate(() => (0, eval)('select')('w1'));
  await expect(page.locator('#log')).toContainText('old worker line');
  await expect(page.locator('#log')).toContainText(/⇐ .*: do it/);
  await expect(page.locator('#log')).toContainText('■ done · $0.500');
});

// An archived log with idle agents `ids` that each wrote 'old <id> line', and `extra` more arbiter lines; restored, so a page can open it.
async function lazyWorkspace(page: any, ids: string[], extra = 0) {
  const name = uniq('lz'), ws = await createWs(page, name);
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const at = Date.now() - 3600_000, lines: object[] = [];
  for (const id of ids) {
    lines.push({ type: 'spawned', at, agent: { id, name: id, task: 't', cwd: tmp('agent'), status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' } });
    lines.push({ type: 'text', at: at + 1, agentId: id, text: `old ${id} line` });
  }
  for (let i = 0; i < extra; i++) lines.push({ type: 'text', at: at + 10 + i, agentId: 'arbiter', text: `arbiter line ${i}` });
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  return ws;
}
const selectAgent = (page: any, id: string) => page.evaluate((id: string) => (0, eval)('select')(id), id);
const count = (page: any, text: RegExp) => page.locator('#log div', { hasText: text }).count(); // the lines of an agent that was sent `say X`: the message `⇐ …: say X` and the text `X`

test('a line that arrives live while a log loads shows once, whichever of the stream and the fetch is first', async ({ page }) => {
  const ws = await lazyWorkspace(page, ['wa', 'wb']);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  // wa: the server answers first, the page gets the answer after the live line; wb: the server answers after the live line
  await page.route('**/api/agent-log**', async (route) => {
    if (route.request().url().includes('id=wa')) { const res = await route.fetch(); await gate; await route.fulfill({ response: res }); }
    else { await gate; await route.continue(); }
  });
  await selectAgent(page, 'wa');
  await expect(page.locator('#log')).toContainText('loading the log');
  expect((await post(page, '/api/send', { ws, id: 'wa', text: 'say live A' })).ok()).toBe(true);
  await expect.poll(() => page.evaluate(() => (0, eval)('agents').get('wa').log.length)).toBeGreaterThan(0);
  await selectAgent(page, 'wb');
  expect((await post(page, '/api/send', { ws, id: 'wb', text: 'say live B' })).ok()).toBe(true);
  await expect.poll(() => page.evaluate(() => (0, eval)('agents').get('wb').log.length)).toBeGreaterThan(0);
  release();
  await expect(page.locator('#log')).toContainText('old wb line');
  await expect(page.locator('#log')).toContainText('live B');
  expect(await count(page, /: say live B$/)).toBe(1);
  expect(await count(page, /^live B$/)).toBe(1);
  await selectAgent(page, 'wa');
  await expect(page.locator('#log')).toContainText('old wa line');
  await expect(page.locator('#log')).toContainText('live A');
  expect(await count(page, /: say live A$/)).toBe(1);
  expect(await count(page, /^live A$/)).toBe(1);
});

test('after the event stream reconnects, the open agent log shows new lines', async ({ page }) => {
  const ws = await lazyWorkspace(page, ['wr']);
  await selectAgent(page, 'wr');
  await expect(page.locator('#log')).toContainText('old wr line');
  await page.evaluate(() => (0, eval)('connect')()); // what the browser does after a dropped stream
  await expect(page.locator('#log')).toContainText('old wr line');
  expect((await post(page, '/api/send', { ws, id: 'wr', text: 'say after reconnect' })).ok()).toBe(true);
  await expect(page.locator('#log')).toContainText('after reconnect');
  await expect(page.locator('#log')).not.toContainText('loading the log');
  expect(await count(page, /^old wr line$/)).toBe(1);
});

test('a log of more than 300 lines builds the last 300 and an "earlier lines" link builds the rest', async ({ page }) => {
  await lazyWorkspace(page, [], 350);
  const more = page.locator('#log .more');
  await expect(more).toHaveText('▲ 50 earlier lines');
  await expect(page.locator('#log div', { hasText: /^arbiter line \d+$/ })).toHaveCount(300);
  await expect(page.locator('#log div', { hasText: /^arbiter line 49$/ })).toHaveCount(0);
  await more.click();
  await expect(page.locator('#log div', { hasText: /^arbiter line \d+$/ })).toHaveCount(350);
  await expect(page.locator('#log .more')).toHaveCount(0);
});

test('a live board note shows its note number, not its position in the log', async ({ page }) => {
  const ws = await lazyWorkspace(page, [], 40);
  expect((await post(page, '/api/board', { ws, to: ['all'], text: 'hello note' })).ok()).toBe(true);
  await expect(page.locator('#log')).toContainText(/✎ board #1 from .*: hello note/);
});

test('an open agent that the new snapshot does not have closes the panel after a reconnect', async ({ page }) => {
  await lazyWorkspace(page, ['wx']);
  await selectAgent(page, 'wx');
  await expect(page.locator('#log')).toContainText('old wx line');
  await page.evaluate(() => (0, eval)("selected = 'ghost'")); // the open agent is not in the snapshot: its removal is not in the log the new stream replays
  await page.evaluate(() => (0, eval)('connect')());
  await expect(page.locator('#panel')).not.toHaveClass(/open/);
  expect(await page.evaluate(() => (0, eval)('selected'))).toBe(null);
});

test('a switch opens the chat at once with a placeholder, drops the old workspace, and shows the new log at ready', async ({ page }) => {
  const a = uniq('sa'), b = uniq('sb'), old = uniq('OLDTEXT'), fresh = uniq('NEWTEXT');
  const wa = await createWs(page, a), wb = await createWs(page, b);
  await say(page, wa, `say ${old}`);
  await say(page, wb, `say ${fresh}`);
  await open(page, a);
  await expect(page.locator('#log')).toContainText(old);
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route((u) => u.pathname === '/api/events' && u.searchParams.get('ws') === wb, async (route) => { await held; await route.continue(); }); // a busy server: the snapshot is late
  await tab(page, b).click();
  await expect(page.locator('#panel')).toHaveClass(/open/);
  await expect(page.locator('#log')).toContainText('loading…');
  await expect(page.locator('#log')).not.toContainText(old);
  expect(await page.evaluate('selected')).toBe('arbiter');
  release();
  await expect(page.locator('#log')).toContainText(fresh);
  await expect(page.locator('#log')).not.toContainText('loading…');
  await expect(page.locator('#log')).not.toContainText(old);
  await expect(page.locator('#panel')).toHaveClass(/open/);
});

test('after a switch the header and the core show the real model, effort and status of the new workspace', async ({ page }) => {
  const a = uniq('ha'), b = uniq('hb');
  await createWs(page, a);
  const wb = await createWs(page, b);
  expect((await post(page, '/api/config', { ws: wb, id: 'arbiter', effort: 'high' })).ok()).toBe(true);
  await say(page, wb, 'sleep 15000'); // a turn that keeps Jarvis running
  await open(page, a);
  await expect(page.locator('#pmeta')).not.toContainText('high');
  await tab(page, b).click();
  await expect(page.locator('#log')).not.toContainText('loading…');
  await expect(page.locator('#pmeta')).toContainText('high');
  await expect(page.locator('#core')).toHaveClass(/running/);
});

// A workspace past the rotation bound (20k events): the server keeps only the fresh tail in RAM, the disk file
// keeps everything. A switch renders the chat through the bounded tail fetch, and "earlier lines" reads the whole
// log back from disk, so nothing is lost and boot replay from disk still restores state.
test('a workspace past the rotation bound switches on its tail, and "earlier lines" fetches the whole disk log', async ({ page }) => {
  test.setTimeout(90_000);
  const name = uniq('rot'), ws = await createWs(page, name);
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const n = 20_100; // past HISTORY_MAX_EVENTS (20k): boot replay rotates the RAM tail down to 15k
  const lines: string[] = [];
  for (let i = 0; i < n; i++) lines.push(JSON.stringify({ type: 'text', at: 1 + i, agentId: 'arbiter', text: `rot line ${i}` }));
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), lines.join('\n') + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  await expect(page.locator('#log')).toContainText(`rot line ${n - 1}`); // the chat tail renders
  await expect(page.locator('#log div', { hasText: /^rot line \d+$/ })).toHaveCount(300); // only the built tail
  await expect(page.locator('#log .more')).toHaveText('▲ earlier lines'); // the tail window: the count lives on the server
  const whole = await page.evaluate(async ([ws, n]) => {
    const r = await fetch(`/api/agent-log?ws=${ws}&id=arbiter&pos=0`); // the whole log, served from disk past the rotation
    const { pos, events } = await r.json();
    return { pos, texts: events.filter((e: any) => e.type === 'text').length, last: events.at(-1).text };
  }, [ws, n]);
  expect(whole.texts).toBe(n); // rotation dropped RAM only: the disk still answers every event
  expect(whole.pos).toBeGreaterThanOrEqual(n);
  expect(whole.last).toBe(`rot line ${n - 1}`);
  await page.locator('#log .more').click();
  await expect(page.locator('#log div', { hasText: /^rot line \d+$/ })).toHaveCount(n); // the full log renders
  await expect(page.locator('#log .more')).toHaveCount(0);
});
