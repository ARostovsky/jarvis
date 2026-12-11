import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, events, say, tmp, uniq, open, jobsBlock, jobsWorkspace, watchJobs, archivePolling, showAllColumns, type Page } from '../helpers.ts';

// The columns button and popover of the Jobs and Pipelines panels: one shared implementation, so each check runs on both panels.
const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
const caller = (page: Page, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, tool(name, input), 'result', `say ${mark}`);
  await expect.poll(() => events(ws).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text === mark)).toBe(true);
};
const TIX = `pipeline: tix
version: 1
source: {kind: list, items: [{id: t1, title: Fix login, link: "https://tracker.test/t1"}, {id: t2, title: Add export}, {id: t3, title: Rename the settings page so users find it}]}
goal: {done: 3}
pool: 3
start: a
steps:
  a:
    agent: {name: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;
const agentOf = (ws: string, item: string) => ([...events(ws)].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item && e.agent) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string;
const block = (page: Page, pid: string) => page.locator(`#panels section.pn[data-panel="${pid}"]`);
const popover = (page: Page) => page.locator('.cpop');
const hiddenKey = (ws: string, id: string) => `jarvis.colhidden.${ws}.${id}`;
const store = (page: Page, key: string) => page.evaluate((k) => ((window as any).__rawGet as typeof Storage.prototype.getItem).call(localStorage, k), key);
const labels = (blk: ReturnType<typeof block>) => blk.locator('.ch > .chc').allTextContents();
// A panel with two jobs (one failed with an error line) and a pipeline of three items (one escalated), wide.
async function setup(page: Page) {
  await showAllColumns(page);
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  p.set('e1', { state: 'failed', step: 'collect_coverage', detail: 'some detail', error: 'it broke badly', progress: { done: 1, total: 4 } });
  p.set('e2', { state: 'running', step: 'collect_coverage', detail: 'other detail', progress: { done: 1, total: 4 } });
  await watchJobs(page, p.ws, p.name, ['e1', 'e2']);
  const call = caller(page, p.ws);
  const f = join(tmp('panelcols'), 'tix.yaml'); writeFileSync(f, TIX);
  await call('pipeline_start', { spec: f });
  const J = jobsBlock(page), P = block(page, 'pipeline:tix');
  await expect(P.locator('li.pi')).toHaveCount(3);
  await expect(J.locator('li.jr')).toHaveCount(2);
  await call('pipeline_advance', { pipeline: 'tix', item: 't2', verdict: 'failed', agent: agentOf(p.ws, 't2') });
  await expect(P.locator('.pneed')).toHaveCount(1);
  const pg = (await page.locator('#pgrip').boundingBox())!;
  await page.mouse.move(pg.x + pg.width / 2, pg.y + 100); await page.mouse.down(); await page.mouse.move(pg.x - 900, pg.y + 100, { steps: 5 }); await page.mouse.up();
  await expect(J.locator('.ch .cb')).toBeVisible();
  await expect(P.locator('.ch .cb')).toBeVisible();
  const reload = async () => { await page.reload(); await open(page, p.wsName); await expect(P.locator('li.pi')).toHaveCount(3); await expect(J.locator('li.jr')).toHaveCount(2); };
  return { ...p, J, P, call, reload };
}
// Everything layout-related of a panel in one evaluate: tracks, header labels and the x/width of the cells of the first row, the button.
const geometry = (blk: ReturnType<typeof block>) => blk.evaluate((el) => {
  const r = (e: Element | null) => { const b = e?.getBoundingClientRect(); return b ? [Math.round(b.x * 10) / 10, Math.round(b.y * 10) / 10, Math.round(b.width * 10) / 10, Math.round(b.height * 10) / 10] : null; };
  const list = el.querySelector('.pn-list') as HTMLElement;
  return { tracks: getComputedStyle(list).gridTemplateColumns.split(' ').length, heads: [...el.querySelectorAll('.ch > .chc')].map((c) => [(c as HTMLElement).dataset.col, r(c)]), cells: [...el.querySelectorAll('li.jr .l1 > *, li.jr .l2 > *')].map((c) => [c.className, r(c)]), btn: r(el.querySelector('.cb')), head: r(el.querySelector('.ch')), row: r(el.querySelector('li.jr')) };
});
// header labels sit exactly over their cells
const over = (blk: ReturnType<typeof block>, cells: Record<string, string>) => blk.evaluate((el, m) => {
  const row = el.querySelector('li.jr')!;
  return [...el.querySelectorAll('.ch > .chc')].filter((c) => (c as HTMLElement).offsetWidth).map((c) => { const k = (c as HTMLElement).dataset.col!, cell = row.querySelector(m[k]) as HTMLElement | null; return cell && cell.offsetWidth ? Math.round(c.getBoundingClientRect().left - cell.getBoundingClientRect().left) : 0; });
}, cells);
const JOB = { name: '.lab', step: '.step', det: '.det', prog: '.prog', dur: '.dur' };
const PIPE = { ticket: '.ptk', status: '.pst', prog: '.prog', who: '.pwho', title: '.pt', dur: '.dur' };
const PANELS = [
  { name: 'Jobs', id: 'jobs', block: (p: Page) => jobsBlock(p), essential: 'Job', hide: 'Step', key: 'step', cell: '.step', all: ['Job', 'Source', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost'] },
  { name: 'Pipelines', id: 'pipeline:tix', block: (p: Page) => block(p, 'pipeline:tix'), essential: 'Ticket', hide: 'Agent / run', key: 'who', cell: '.pwho', all: ['Ticket', 'Status', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time'] },
];
test.afterEach(({ page }) => archivePolling(page));

for (const P of PANELS) {
  test(`${P.name}: the columns popover hides and shows a column in the header and every row, keeps the others in place, counts them on the button and survives a reload; Reset brings everything back`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page), btn = blk.locator('.ch .cb');
    await expect(btn).toHaveAttribute('aria-label', 'Columns');
    await expect(btn.locator('b')).toBeHidden();
    const base = await geometry(blk);
    const handles = await blk.locator('.pn-cr:visible').count(); // one per column
    await btn.click();
    await expect(popover(page)).toBeVisible();
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    // checkboxes in the current order; the essential one is checked, disabled and says so
    const names = popover(page).locator('label span:first-of-type');
    await expect(names).toHaveText(P.all);
    const ess = popover(page).locator('label', { hasText: P.essential }).first();
    await expect(ess.locator('input')).toBeDisabled(); await expect(ess.locator('input')).toBeChecked(); await expect(ess.locator('.hint')).toHaveText('always');
    await expect(popover(page).locator('.rs')).toHaveAttribute('aria-disabled', 'true');
    // the button takes no room: the layout is the same with the button and its fade taken out of the header
    const bare = await blk.evaluate((el) => {
      const m = () => ({ tracks: getComputedStyle(el.querySelector('.pn-list')!).gridTemplateColumns, xs: [...el.querySelectorAll('.ch > .chc, li.jr .l1 > *, li.jr .l2 > *')].map((c) => { const b = c.getBoundingClientRect(); return [c.className, b.x, b.width]; }), h: el.querySelector('.ch')!.getBoundingClientRect().height });
      const ch = el.querySelector('.ch')!, nodes = [...ch.querySelectorAll('.cb-fade, .cb')], a = m(); nodes.forEach((n) => n.remove()); const b = m(); ch.append(...nodes); return { a, b, pos: nodes.map((n) => getComputedStyle(n).position) };
    });
    expect(bare.a).toEqual(bare.b); expect(bare.pos).toEqual(['absolute', 'absolute']);
    // opening the popover moves nothing
    expect(await geometry(blk)).toEqual(base);
    // hide: one click, the popover stays open and keeps the focus
    await popover(page).locator('label', { hasText: P.hide }).locator('input').uncheck();
    await expect(blk.locator(`.ch > .chc[data-col="${P.key}"]`)).toHaveCount(0);
    expect(await labels(blk)).toEqual(P.all.filter((l) => l !== P.hide));
    await expect(popover(page)).toBeVisible();
    await expect(popover(page).locator('label', { hasText: P.hide }).locator('input')).toBeFocused();
    const after = await geometry(blk);
    expect(after.tracks).toBe(base.tracks - 1);
    await expect(blk.locator('.pn-cr:visible')).toHaveCount(handles - 1); await expect(blk.locator(`.pn-cr[data-col="${P.key}"]`)).toBeHidden();
    expect(after.btn).toEqual(base.btn); expect(after.head).toEqual(base.head); // the badge appears in a fixed slot
    await expect(btn.locator('b')).toHaveText('1'); await expect(btn).toHaveAttribute('aria-label', 'Columns, 1 hidden');
    await expect(blk.locator(`li.jr ${P.cell}`).first()).toBeHidden();
    // the header labels still sit over their cells
    expect((await over(blk, P.id === 'jobs' ? JOB : PIPE)).every((d) => d === 0)).toBe(true);
    expect(await store(page, hiddenKey(s.ws, P.id))).toBe(JSON.stringify([P.key]));
    await expect(popover(page).locator('.rs')).toHaveAttribute('aria-disabled', 'false');
    // the badge counts two, then one again; the button never moves
    await popover(page).locator('label', { hasText: P.all.at(-1)! }).locator('input').uncheck();
    await expect(btn.locator('b')).toHaveText('2');
    expect((await geometry(blk)).btn).toEqual(base.btn);
    await popover(page).locator('label', { hasText: P.all.at(-1)! }).locator('input').check();
    await expect(btn.locator('b')).toHaveText('1');
    // reload: still hidden, the popover reads it
    await s.reload();
    await expect(blk.locator(`.ch > .chc[data-col="${P.key}"]`)).toHaveCount(0);
    await expect(blk.locator('.ch .cb b')).toHaveText('1');
    await blk.locator('.ch .cb').click();
    await expect(popover(page).locator('label', { hasText: P.hide }).locator('input')).not.toBeChecked();
    // Reset: hidden, order and widths of this panel only
    await page.evaluate(([k, o]) => { localStorage.setItem(k, JSON.stringify({ title: 90, dur: 80 })); localStorage.setItem(o, '["dur"]'); }, [`jarvis.cols.${s.ws}.${P.id}`, `jarvis.colorder.${s.ws}.${P.id}`]);
    await popover(page).locator('.rs').click();
    await expect(blk.locator('.ch > .chc').first()).toHaveText(P.all[0]);
    expect(await labels(blk)).toEqual(P.all);
    expect(await geometry(blk)).toEqual(base);
    for (const k of [hiddenKey(s.ws, P.id), `jarvis.colorder.${s.ws}.${P.id}`, `jarvis.cols.${s.ws}.${P.id}`]) expect(await store(page, k)).toBeNull();
    await expect(blk.locator('.ch .cb b')).toBeHidden();
    await expect(popover(page).locator('.rs')).toHaveAttribute('aria-disabled', 'true');
  });
}

const setHidden = (page: Page, ws: string, id: string, raw: string) => page.evaluate(([k, v]) => localStorage.setItem(k, v), [hiddenKey(ws, id), raw]);
// how far a spanning line (the reason of an escalated item, the error of a job) is from the left and right edge of its row
const spans = (blk: ReturnType<typeof block>, row: string, line: string) => blk.evaluate((el, [r, q]) => { const li = el.querySelector(r)!, a = li.getBoundingClientRect(), n = li.querySelector(q)!.getBoundingClientRect(); return { left: Math.round(n.left - a.left), right: Math.round(a.right - n.right) }; }, [row, line]);

for (const P of PANELS) {
  test(`${P.name}: stored hidden columns are read gracefully; a hidden first, last or Title-adjacent column leaves no empty track and the labels stay over their cells; the spanning line stays the width of the row; the essential column never hides`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page), cells = P.id === 'jobs' ? JOB : PIPE;
    const essKey = P.id === 'jobs' ? 'name' : 'ticket', total = (await geometry(blk)).tracks;
    const check = async (raw: string, shown: string[], tracks: number) => {
      await setHidden(page, s.ws, P.id, raw); await s.reload();
      await expect.poll(() => labels(blk)).toEqual(shown);
      const g = await geometry(blk);
      expect(g.tracks, raw).toBe(tracks);
      expect((await over(blk, cells)).every((d) => d === 0), raw).toBe(true);
      return g;
    };
    // junk, wrong types, unknown names: nothing hidden; the essential and pinned names are dropped
    for (const junk of ['{"a":1}', '"str"', '[1,', '7', 'null', '[null, 5, "bogus"]', `["${essKey}", "x"]`]) await check(junk, P.all, total);
    await check(`["${essKey}", "bogus", 5, "${P.key}"]`, P.all.filter((l) => l !== P.hide), total - 1);
    // a hidden column that is first in the order, one that is last, one next to the essential column
    const first = P.id === 'jobs' ? 'step' : 'status', last = P.id === 'jobs' ? 'cost' : 'dur', firstLabel = P.id === 'jobs' ? 'Step' : 'Status', lastLabel = P.id === 'jobs' ? 'Cost' : 'Time';
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`jarvis.colorder.${s.ws}.${P.id}`, JSON.stringify([first])]);
    await check(`["${first}"]`, P.all.filter((l) => l !== firstLabel), total - 1);
    await page.evaluate((k) => localStorage.removeItem(k), `jarvis.colorder.${s.ws}.${P.id}`);
    await check(`["${last}"]`, P.all.filter((l) => l !== lastLabel), total - 1);
    await check(`["${P.key}"]`, P.all.filter((l) => l !== P.hide), total - 1);
    // the spanning line: the reason of an escalated item, the error of a job
    if (P.id !== 'jobs') {
      const sp = await spans(blk, 'li.pi[data-item="t2"]', '.pneed'); expect(sp.left).toBeLessThanOrEqual(48); expect(sp.right).toBeLessThanOrEqual(4);
    } else {
      expect((await spans(blk, 'li.jr', '.err')).left).toBeGreaterThan(150); // beside the detail column
      await check('["det"]', P.all.filter((l) => l !== 'Detail'), total); // no flexible column left: one filler track takes the room
      const sp = await spans(blk, 'li.jr', '.err'); expect(sp.left).toBeLessThanOrEqual(24); expect(sp.right).toBeGreaterThanOrEqual(30); // detail hidden: the error takes the row up to the cross
    }
    // every column that can hide, hidden: the essential column (and the cross) stays
    const all = P.id === 'jobs' ? ['jobSource', 'id', 'step', 'det', 'prog', 'dur', 'cost'] : ['status', 'retry', 'prog', 'who', 'title', 'dur'];
    await check(JSON.stringify(all), [P.essential], P.id === 'jobs' ? 3 : 2);
  });
}

for (const P of PANELS) {
  test(`${P.name}: the popover works from the keyboard (arrows, Space, Tab out), Escape closes it and returns the focus without leaving the page, a click outside closes it, an inert Reset does nothing, a narrow panel shows every column and has no button`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page), btn = blk.locator('.ch .cb'), pop = popover(page);
    await page.evaluate(() => { (window as any).esc = 0; addEventListener('keydown', (e) => { if (e.key === 'Escape') (window as any).esc++; }); });
    const escSeen = () => page.evaluate(() => (window as any).esc as number);
    const boxes = pop.locator('input:not(:disabled)');
    // Enter on the focused button opens it; the first enabled checkbox has the focus
    await btn.focus(); await page.keyboard.press('Enter');
    await expect(pop).toBeVisible();
    await expect(boxes.first()).toBeFocused();
    // ArrowDown steps over the disabled box, wraps through Reset; Space toggles
    await page.keyboard.press('ArrowDown'); await expect(boxes.nth(1)).toBeFocused();
    await page.keyboard.press('Space'); await expect(boxes.nth(1)).not.toBeChecked();
    await expect(btn.locator('b')).toHaveText('1');
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await expect(pop.locator('.rs')).toBeFocused();
    await page.keyboard.press('ArrowDown'); await expect(boxes.first()).toBeFocused();
    // Reset by keyboard
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
    await expect(btn.locator('b')).toBeHidden();
    await expect(boxes.nth(1)).toBeChecked();
    // an inert Reset (nothing changed) does nothing and stays open
    await expect(pop.locator('.rs')).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter'); await expect(pop).toBeVisible();
    // Escape: closed, the focus back on the button, the page's own Escape did not run
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden(); await expect(btn).toBeFocused(); await expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(await escSeen()).toBe(0);
    // Tab past the last control closes and returns to the button; Shift+Tab from the first does the same
    await page.keyboard.press('Space'); await expect(pop).toBeVisible();
    await page.keyboard.press('Shift+Tab'); await expect(pop).toBeHidden(); await expect(btn).toBeFocused();
    await page.keyboard.press('Space'); await expect(pop).toBeVisible();
    await page.keyboard.press('ArrowUp'); await expect(pop.locator('.rs')).toBeFocused();
    await page.keyboard.press('Tab'); await expect(pop).toBeHidden(); await expect(btn).toBeFocused();
    // a click on the button toggles; a click outside closes
    await btn.click(); await expect(pop).toBeVisible(); await btn.click(); await expect(pop).toBeHidden();
    await btn.click(); await expect(pop).toBeVisible();
    await blk.locator('.pn-tog').click(); // outside the popover; it also folds the panel, which hides the button
    await expect(pop).toBeHidden(); await expect(btn).toBeHidden();
    await blk.locator('.pn-tog').click(); await expect(btn).toBeVisible();
    await expect(page.locator('.cb[aria-expanded="true"]')).toHaveCount(0);
    // narrowing the panel closes an open popover
    await btn.click(); await expect(pop).toBeVisible();
    await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '440px'));
    await expect(pop).toBeHidden();
    // a narrow panel shows every column whatever is stored, and has no header, no button
    await setHidden(page, s.ws, P.id, JSON.stringify([P.key]));
    await page.reload(); await open(page, s.wsName);
    await expect(blk.locator('li.jr').first()).toBeVisible();
    await expect.poll(async () => { await page.evaluate(() => document.documentElement.style.setProperty('--panel-w', '440px')); return (await page.locator('#panels').boundingBox())!.width; }).toBeLessThan(600); // a late resize may reset the width: set it on every try
    const narrow = await blk.evaluate((el, q) => ({ ch: el.querySelector('.ch') ? getComputedStyle(el.querySelector('.ch')!).display : 'none', cb: (el.querySelector('.cb') as HTMLElement | null)?.offsetParent ?? null, cell: (el.querySelector(q) as HTMLElement | null)?.offsetParent !== null }), P.cell);
    expect(narrow).toEqual({ ch: 'none', cb: null, cell: true });
  });
}

// Screenshots for a human to look at: set PANEL_SHOTS to a folder.
test('screenshots of the columns button and popover', async ({ page }) => {
  test.skip(!process.env.PANEL_SHOTS, 'set PANEL_SHOTS=<folder> to take them');
  const dir = process.env.PANEL_SHOTS!; mkdirSync(dir, { recursive: true });
  const s = await setup(page);
  await setHidden(page, s.ws, 'jobs', '["jobSource","id","cost"]'); await setHidden(page, s.ws, 'pipeline:tix', '["retry","who"]');
  await s.reload();
  await expect(s.J.locator('.ch .cb b')).toHaveText('3');
  await s.J.screenshot({ path: join(dir, 'hide-cols-jobs.png') });
  await s.P.screenshot({ path: join(dir, 'hide-cols-pipelines.png') });
  await s.J.locator('.ch .cb').click();
  await expect(popover(page)).toBeVisible();
  const b = (await s.J.boundingBox())!, pb = (await popover(page).boundingBox())!;
  await page.screenshot({ path: join(dir, 'hide-cols-popover.png'), clip: { x: Math.max(0, pb.x - 700), y: b.y, width: 800 + Math.min(0, pb.x - 700) + 700 > 0 ? Math.min(1100, 1800 - Math.max(0, pb.x - 700)) : 800, height: Math.max(pb.y + pb.height - b.y + 40, 260) } });
});

const ALL: Record<string, Record<string, string>> = {
  jobs: { name: '.lab', jobSource: '.job-source', id: '.l2 > .id, .l2 > a', step: '.step', det: '.det:not(.sw)', prog: '.prog', dur: '.dur', cost: '.cost' },
  'pipeline:tix': { ticket: '.ptk', status: '.pst', retry: '.prt', prog: '.prog', who: '.pwho', title: '.pt', dur: '.dur' },
};
for (const P of PANELS) {
  const flex = P.id === 'jobs' ? { key: 'det', label: 'Detail' } : { key: 'title', label: 'Title' };
  test(`${P.name}: hiding the flexible column (${flex.label}) leaves the empty columns 0 wide and the freed room at the end; a spanning line stops before the cross`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page);
    await setHidden(page, s.ws, P.id, JSON.stringify([flex.key])); await s.reload();
    await expect(blk.locator(`.ch > .chc[data-col="${flex.key}"]`)).toHaveCount(0);
    const r = await blk.evaluate((el, [m]) => {
      const rows = [...el.querySelectorAll('li.jr')], map = m as Record<string, string>;
      const cs = Object.entries(map).map(([k, sel]) => ({ k, filled: rows.some((row) => [...row.querySelectorAll(sel)].some((c) => (c.textContent ?? '').trim() || c.children.length)), w: (el.querySelector(`.ch > .chc[data-col="${k}"]`) as HTMLElement | null)?.offsetWidth ?? null }));
      const row = rows[0], rr = row.getBoundingClientRect(), last = [...row.querySelectorAll('.l1 > *, .l2 > *')].filter((c) => (c as HTMLElement).offsetWidth && !c.matches('.x, .err, .det')).map((c) => c.getBoundingClientRect().right).sort((a, b) => a - b).at(-1)!;
      const x = el.querySelector('li.jr .x') as HTMLElement | null, lines = [...el.querySelectorAll('li.jr .err, li.jr .det.sw, li.pi .pneed, li.pi .err')].map((e) => { const b = e.getBoundingClientRect(), row = e.closest('li')!.getBoundingClientRect(), xr = e.closest('li')!.querySelector('.x')?.getBoundingClientRect(); return { right: b.right, row: row.right, x: xr ? xr.left : null, w: b.width }; });
      return { cs, last: last - rr.left, rowW: rr.width, lines, hasX: !!x };
    }, [ALL[P.id]]);
    for (const c of r.cs) if (!c.filled && c.w !== null) expect(c.w, `${c.k} is empty`).toBe(0);
    expect(r.cs.some((c) => !c.filled)).toBe(true);
    expect(r.last).toBeLessThan(r.rowW * 0.8); // the rest of the row is free room, not spread over the columns
    expect(r.lines.length).toBeGreaterThan(0);
    for (const l of r.lines) { expect(l.w).toBeGreaterThan(200); if (l.x !== null) expect(l.right).toBeLessThanOrEqual(l.x + 0.5); else expect(l.right).toBeLessThanOrEqual(l.row + 0.5); }
    if (P.id === 'jobs') expect(r.hasX).toBe(true);
  });

  test(`${P.name}: hiding the first column in the order makes the next one the first track: it holds the row padding and keeps its saved width`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page), first = P.id === 'jobs' ? 'step' : 'status', next = P.id === 'jobs' ? 'name' : 'ticket', cell = P.id === 'jobs' ? '.lab' : '.ptk';
    await page.evaluate(([a, b, c, ws, id]) => { localStorage.setItem(`jarvis.colorder.${ws}.${id}`, JSON.stringify([a, b])); localStorage.setItem(`jarvis.colhidden.${ws}.${id}`, JSON.stringify([a])); localStorage.setItem(`jarvis.cols.${ws}.${id}`, JSON.stringify({ [b]: 220 })); void c; }, [first, next, cell, s.ws, P.id]);
    await s.reload();
    await expect(blk.locator('.ch > .chc').first()).toHaveAttribute('data-col', next);
    // the cell is its own 220px, the 13px of row padding are in the track, not in the cell
    const w = await blk.locator(`li.jr ${cell}, li.pi ${cell}`).first().evaluate((e) => { const b = e.getBoundingClientRect(), r = e.closest('li')!.getBoundingClientRect(); return { w: Math.round(b.width), x: Math.round(b.left - r.left) }; });
    expect(w).toEqual({ w: 220, x: 13 });
    expect((await over(blk, P.id === 'jobs' ? JOB : PIPE)).every((d) => d === 0)).toBe(true);
  });
}

test('the Reset button keeps the focus through a redraw, and Tab out of it still closes the popover', async ({ page }) => {
  const s = await setup(page), blk = jobsBlock(page), pop = popover(page);
  await blk.locator('.ch .cb').click();
  await pop.locator('label', { hasText: 'Step' }).locator('input').uncheck();
  await expect(pop.locator('.rs')).toHaveAttribute('aria-disabled', 'false');
  await pop.locator('.rs').focus();
  // a redraw of the Jobs panel (a poll brings a new detail) must neither drop the focus nor rebuild the boxes
  await page.evaluate(() => { document.querySelector('.cpop input')!.setAttribute('data-mark', '1'); });
  s.set('e2', { state: 'running', step: 'collect_coverage', detail: 'redrawn', progress: { done: 1, total: 4 } });
  await expect(blk.locator('li.jr .det', { hasText: 'redrawn' })).toBeVisible();
  await expect(pop.locator('.rs')).toBeFocused();
  await expect(pop.locator('input[data-mark="1"]')).toHaveCount(1); // the same boxes: a click during a poll is not lost
  expect(await page.evaluate(() => document.querySelector('.cpop')!.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab'); await expect(pop).toBeHidden(); await expect(blk.locator('.ch .cb')).toBeFocused();
  // after Reset the focus stays in the popover on Reset
  await blk.locator('.ch .cb').click(); await pop.locator('.rs').click();
  await expect(blk.locator('.ch .cb b')).toBeHidden();
  await expect(pop.locator('.rs')).toBeFocused();
  await page.keyboard.press('Tab'); await expect(pop).toBeHidden();
});

for (const P of PANELS) {
  const flex = P.id === 'jobs' ? 'det' : 'title';
  test(`${P.name}: a saved width on the flexible column keeps the empty columns 0 wide at any panel width`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page);
    await page.evaluate(([k, key]) => localStorage.setItem(k, JSON.stringify({ [key]: 200 })), [`jarvis.cols.${s.ws}.${P.id}`, flex]);
    await s.reload();
    const empties = () => blk.evaluate((el, [m]) => {
      const rows = [...el.querySelectorAll('li.jr')], map = m as Record<string, string>;
      return Object.entries(map).filter(([, sel]) => !rows.some((row) => [...row.querySelectorAll(sel)].some((c) => (c.textContent ?? '').trim() || c.children.length))).map(([k]) => [k, (el.querySelector(`.ch > .chc[data-col="${k}"]`) as HTMLElement).offsetWidth]);
    }, [ALL[P.id]]);
    for (const w of [1750, 1100]) {
      await expect.poll(async () => { await page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), w); return Math.abs((await page.locator('#panels').boundingBox())!.width - w); }).toBeLessThan(40);
      await expect.poll(async () => { const e = await empties(); return e.length > 0 && e.every(([, x]) => x === 0); }, `empty columns at ${w}`).toBe(true);
      expect(await blk.locator(`.ch > .chc[data-col="${flex}"]`).evaluate((e) => (e as HTMLElement).offsetWidth)).toBe(200);
    }
  });

  if (P.id !== 'jobs') test(`${P.name}: a panel that folds itself or goes away closes the open popover`, async ({ page }) => {
    test.setTimeout(120_000);
    const s = await setup(page), blk = P.block(page), pop = popover(page);
    await blk.locator('.ch .cb').click(); await expect(pop).toBeVisible();
    await s.call('pipeline_stop', { pid: 'tix' }); // an ended pipeline folds itself
    await expect(blk.locator('.pn-tog')).toHaveAttribute('aria-expanded', 'false');
    await expect(pop).toBeHidden();
    await blk.locator('.pn-tog').click(); await blk.locator('.ch .cb').click(); await expect(pop).toBeVisible();
    for (let i = 0; i < 5; i++) { // five more ended pipelines push this one out
      const f = join(tmp('panelcols'), `more${i}.yaml`); writeFileSync(f, TIX);
      await s.call('pipeline_start', { spec: f }); await s.call('pipeline_stop', { pid: `tix-${i + 2}` });
      if (i < 4) await expect(pop).toBeVisible(); // still open while the panel exists
    }
    await expect(blk).toHaveCount(0);
    await expect(pop).toBeHidden();
  });
}

test('the columns button and popover announce themselves as a dialog', async ({ page }) => {
  const s = await setup(page), btn = jobsBlock(page).locator('.ch .cb');
  await expect(btn).toHaveAttribute('aria-haspopup', 'dialog');
  const id = await btn.getAttribute('aria-controls');
  expect(id).toBeTruthy();
  await btn.click();
  await expect(page.locator(`#${id}`)).toHaveAttribute('role', 'dialog');
  await expect(page.locator(`#${id}`)).toHaveAttribute('aria-label', 'Columns');
  await expect(page.locator(`#${id}`)).toBeVisible();
  void s;
});
