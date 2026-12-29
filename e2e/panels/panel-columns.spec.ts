import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, events, say, tmp, uniq, open, jobsBlock, jobRow, jobsWorkspace, watchRunners, archivePolling, showAllColumns, fakeRunnerSource, onlyRunnerSources, type Page } from '../helpers.ts';
import { setup, block, popover, hiddenKey, setHidden, TIX } from './columns-support.ts';
import { caller, agentOf } from '../pipeline/panel-support.ts';

// The columns button and popover of the Jobs and Pipelines panels: one shared implementation, so each check runs on both panels.
const store = (page: Page, key: string) => page.evaluate((k) => ((window as any).__rawGet as typeof Storage.prototype.getItem).call(localStorage, k), key);
const labels = (blk: ReturnType<typeof block>) => blk.locator('.ch > .chc').allTextContents();
// Everything layout-related of a panel in one evaluate: tracks, header labels and the x/width of the cells of the first row, the button.
// A mid-rebuild read returns null (the row is detached for a moment), so the callers poll; a throw would abort the poll.
const geometry = (blk: ReturnType<typeof block>) => blk.evaluate((el) => {
  const r = (e: Element | null) => { const b = e?.getBoundingClientRect(); return b ? [Math.round(b.x * 10) / 10, Math.round(b.y * 10) / 10, Math.round(b.width * 10) / 10, Math.round(b.height * 10) / 10] : null; };
  const list = el.querySelector('.pn-list');
  if (!list) return null;
  return { tracks: getComputedStyle(list).gridTemplateColumns.split(' ').length, heads: [...el.querySelectorAll('.ch > .chc')].map((c) => [(c as HTMLElement).dataset.col, r(c)]), cells: [...el.querySelectorAll('li.jr .l1 > *, li.jr .l2 > *')].map((c) => [c.className, r(c)]), btn: r(el.querySelector('.cb')), head: r(el.querySelector('.ch')), row: r(el.querySelector('li.jr')) };
});
// header labels sit exactly over their cells
const over = (blk: ReturnType<typeof block>, cells: Record<string, string>) => blk.evaluate((el, m) => {
  const row = el.querySelector('li.jr');
  if (!row) return null;
  return [...el.querySelectorAll('.ch > .chc')].filter((c) => (c as HTMLElement).offsetWidth).map((c) => { const k = (c as HTMLElement).dataset.col!, cell = row.querySelector(m[k]) as HTMLElement | null; return cell && cell.offsetWidth ? Math.round(c.getBoundingClientRect().left - cell.getBoundingClientRect().left) : 0; });
}, cells);
// A layout read that held still over two polls: the panel re-renders on every poll round, and a read that
// lands mid-rebuild sees a detached or half-laid-out row.
const stable = async <T>(read: () => Promise<T | null>): Promise<T> => {
  let prev: string | undefined;
  await expect.poll(async () => { const cur = await read(); if (cur === null) return false; const s = JSON.stringify(cur); const ok = s === prev; prev = s; return ok; }).toBe(true);
  return JSON.parse(prev!);
};
const JOB = { name: '.lab', runnerSource: '.runner-source', id: '.l2 > .id, .l2 > a', step: '.step', det: '.jx', prog: '.prog', dur: '.dur', cost: '.cost' }; // Detail: the one jx box (detail, error, chip, stale note)
const PIPE = { ticket: '.ptk', status: '.pst', prog: '.prog', who: '.pwho', title: '.pt', dur: '.dur' };
const PANELS = [
  { name: 'Jobs', id: 'jobs', block: (p: Page) => jobsBlock(p), essential: 'Job', hide: 'Step', key: 'step', cell: '.step', all: ['Job', 'Runner', 'Id', 'Step', 'Detail', 'Progress', 'Time', 'Cost'] },
  { name: 'Pipelines', id: 'pipeline:tix', block: (p: Page) => block(p, 'pipeline:tix'), essential: null, hide: 'Ticket', key: 'ticket', cell: '.ptk', all: ['Ticket', 'Step', 'Retry', 'Steps', 'Agent / run', 'Title', 'Time'] },
];
// What folds the panel: the head title, the same toggle for every kind.
const foldSel = (_id: string) => '.pn-tog';
test.afterEach(({ page }) => archivePolling(page));

for (const P of PANELS) {
  test(`${P.name}: the columns popover hides and shows a column in the header and every row, keeps the others in place, counts them on the button and survives a reload; Reset brings everything back`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page), btn = blk.locator('.ch .cb');
    await expect(btn).toHaveAttribute('aria-label', 'Columns');
    await expect(blk.locator('.cb-slot b')).toBeHidden();
    const base = await stable(() => geometry(blk));
    const handles = await blk.locator('.pn-cr:visible').count(); // one per column
    await btn.click();
    await expect(popover(page)).toBeVisible();
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    // checkboxes in the current order; the essential one (Jobs only: the pipeline Ticket column hides like any other) is checked, disabled and says so
    const names = popover(page).locator('label span:first-of-type');
    await expect(names).toHaveText(P.all);
    await expect(popover(page).locator('input:disabled')).toHaveCount(P.essential ? 1 : 0);
    if (P.essential) {
      const ess = popover(page).locator('label', { hasText: P.essential }).first();
      await expect(ess.locator('input')).toBeDisabled(); await expect(ess.locator('input')).toBeChecked(); await expect(ess.locator('.hint')).toHaveText('always');
    }
    await expect(popover(page).locator('.rs')).toHaveAttribute('aria-disabled', 'true');
    // the button sits in the pinned last track, a compact 24px icon-slot inside the 22px header row: it never widens the grid
    const slot = await stable(() => blk.evaluate((el) => {
      const list = el.querySelector('.pn-list'), cb = el.querySelector('.cb');
      if (!list || !cb) return null;
      const tracks = getComputedStyle(list).gridTemplateColumns.split(' ').map(parseFloat);
      const b = cb.getBoundingClientRect();
      return { last: tracks.at(-1) ?? 0, w: Math.round(b.width), h: Math.round(b.height) };
    }));
    expect(slot.last).toBe(P.id === 'jobs' ? 31 : 24); // jobs: the 31px # track is last, it carries the row cross under the chip; pipeline: the fixed cb icon-slot
    expect(slot.w).toBe(24); expect(slot.h).toBe(19); // 19px in the 22px row: 1px of air above and below the 21px fill
    // opening the popover moves nothing
    expect(await stable(() => geometry(blk))).toEqual(base);
    // hide: one click, the popover stays open and keeps the focus
    await popover(page).locator('label', { hasText: P.hide }).locator('input').uncheck();
    await expect(blk.locator(`.ch > .chc[data-col="${P.key}"]`)).toHaveCount(0);
    expect(await labels(blk)).toEqual(P.all.filter((l) => l !== P.hide));
    await expect(popover(page)).toBeVisible();
    await expect(popover(page).locator('label', { hasText: P.hide }).locator('input')).toBeFocused();
    const after = await stable(() => geometry(blk));
    expect(after.tracks).toBe(base.tracks - 1);
    await expect(blk.locator('.pn-cr:visible')).toHaveCount(handles - 1); await expect(blk.locator(`.pn-cr[data-col="${P.key}"]`)).toBeHidden();
    expect(after.head).toEqual(base.head); expect(after.btn![1]).toBe(base.btn![1]); // the badge overhangs the corner inside the fixed 24px slot: nothing moves
    await expect(blk.locator('.cb-slot b')).toHaveText('1'); await expect(btn).toHaveAttribute('aria-label', 'Columns'); // the count lives in the badge, the label stays the one word
    // the badge is a notification dot overhanging the button's corner: it never touches the glyph, and the marker of the handle that sits over the button stays off
    const dot = await btn.evaluate((b) => {
      const range = document.createRange(); range.setStart(b.firstChild!, 0); range.setEnd(b.firstChild!, (b.firstChild as Text).length);
      const g = range.getBoundingClientRect(), d = b.querySelector('b')!.getBoundingClientRect();
      const hit = b.closest('.pn-wrap')!.querySelector('.pn-cr.over-cb');
      return { inter: g.left < d.right && d.left < g.right && g.top < d.bottom && d.top < g.bottom, mark: hit ? getComputedStyle(hit, '::after').display : null };
    });
    expect(dot.inter).toBe(false); // zero glyph pixels under the badge
    // jobs: the 31px # track holds the chip fully, no handle sits over the button any more; pipeline: the chip still overhangs the last movable column's edge, the marker over it stays off
    expect(dot.mark).toBe(P.id === 'jobs' ? null : 'none');
    await expect(blk.locator(`li.jr ${P.cell}`).first()).toBeHidden();
    // the header labels still sit over their cells
    await expect.poll(async () => { const ds = await over(blk, P.id === 'jobs' ? JOB : PIPE); return ds !== null && ds.every((d) => d === 0); }, { message: 'the header labels still sit over their cells' }).toBe(true);
    expect(await store(page, hiddenKey(s.ws, P.id))).toBe(JSON.stringify([P.key]));
    await expect(popover(page).locator('.rs')).toHaveAttribute('aria-disabled', 'false');
    // the badge counts two, then one again; the button never moves
    await popover(page).locator('label', { hasText: P.all.at(-1)! }).locator('input').uncheck();
    // the badge counts only hidden columns some row fills: both do here, the pipeline's Time included, since every running row carries its live duration
    await expect(blk.locator('.cb-slot b')).toHaveText('2');
    expect((await stable(() => geometry(blk))).btn![1]).toBe(base.btn![1]);
    await popover(page).locator('label', { hasText: P.all.at(-1)! }).locator('input').check();
    await expect(blk.locator('.cb-slot b')).toHaveText('1');
    // reload: still hidden, the popover reads it
    await s.reload();
    await expect(blk.locator(`.ch > .chc[data-col="${P.key}"]`)).toHaveCount(0);
    await expect(blk.locator('.ch .cb-slot b')).toHaveText('1');
    await blk.locator('.ch .cb').click();
    await expect(popover(page).locator('label', { hasText: P.hide }).locator('input')).not.toBeChecked();
    // Reset: hidden, order and widths of this panel only
    await page.evaluate(([k, o]) => { localStorage.setItem(k, JSON.stringify({ title: 90, dur: 80 })); localStorage.setItem(o, '["dur"]'); }, [`jarvis.cols.${s.ws}.${P.id}`, `jarvis.colorder.${s.ws}.${P.id}`]);
    await popover(page).locator('.rs').click();
    await expect(blk.locator('.ch > .chc').first()).toHaveText(P.all[0]);
    expect(await labels(blk)).toEqual(P.all);
    expect(await stable(() => geometry(blk))).toEqual(base);
    for (const k of [hiddenKey(s.ws, P.id), `jarvis.colorder.${s.ws}.${P.id}`, `jarvis.cols.${s.ws}.${P.id}`]) expect(await store(page, k)).toBeNull();
    await expect(blk.locator('.ch .cb-slot b')).toBeHidden();
    await expect(popover(page).locator('.rs')).toHaveAttribute('aria-disabled', 'true');
  });
}

// how far a spanning line (the reason of an escalated item, the error of a job) is from the left and right edge of its row; null mid-rebuild
const spans = (blk: ReturnType<typeof block>, row: string, line: string) => blk.evaluate((el, [r, q]) => { const li = el.querySelector(r), n = li?.querySelector(q); if (!li || !n) return null; const a = li.getBoundingClientRect(), b = n.getBoundingClientRect(); return { left: Math.round(b.left - a.left), right: Math.round(a.right - b.right) }; }, [row, line]);

for (const P of PANELS) {
  test(`${P.name}: stored hidden columns are read gracefully; a hidden first, last or Title-adjacent column leaves no empty track and the labels stay over their cells; a hidden Detail never paints over the row; the Jobs essential column never hides`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page), cells = P.id === 'jobs' ? JOB : PIPE;
    const essKey = P.id === 'jobs' ? 'name' : 'cb', total = (await stable(() => geometry(blk))).tracks; // the pipeline has no essential column: the pinned cb is the name junk storage cannot hide
    const check = async (raw: string, shown: string[], tracks: number) => {
      await setHidden(page, s.ws, P.id, raw); await s.reload();
      await expect.poll(() => labels(blk)).toEqual(shown);
      // geometry and over poll: the re-render after the reload replaces the rows, and a read can land mid-rebuild
      let g: Awaited<ReturnType<typeof geometry>> = null;
      await expect.poll(async () => { g = await geometry(blk); return g?.tracks === tracks; }, { message: `the tracks stay ${tracks}: ${raw}` }).toBe(true);
      await expect.poll(async () => { const ds = await over(blk, cells); return ds !== null && ds.every((d) => d === 0); }, { message: `the labels stay over their cells: ${raw}` }).toBe(true);
      return g!;
    };
    // junk, wrong types, unknown names: nothing hidden; the essential and pinned names are dropped
    for (const junk of ['{"a":1}', '"str"', '[1,', '7', 'null', '[null, 5, "bogus"]', `["${essKey}", "x"]`]) await check(junk, P.all, total);
    await check(`["${essKey}", "bogus", 5, "${P.key}"]`, P.all.filter((l) => l !== P.hide), total - 1);
    // a hidden column that is first in the order, one that is last, one next to the essential column
    const first = P.id === 'jobs' ? 'step' : 'status', last = P.id === 'jobs' ? 'cost' : 'dur', firstLabel = 'Step', lastLabel = P.id === 'jobs' ? 'Cost' : 'Time';
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`jarvis.colorder.${s.ws}.${P.id}`, JSON.stringify([first])]);
    await check(`["${first}"]`, P.all.filter((l) => l !== firstLabel), total - 1);
    await page.evaluate((k) => localStorage.removeItem(k), `jarvis.colorder.${s.ws}.${P.id}`);
    await check(`["${last}"]`, P.all.filter((l) => l !== lastLabel), total - 1);
    await check(`["${P.key}"]`, P.all.filter((l) => l !== P.hide), total - 1);
    // the in-cell line: the reason of an escalated item, the error of a job
    if (P.id !== 'jobs') {
      let one: number[] | null = null;
      await expect.poll(async () => { one = await blk.evaluate((el) => { const li = el.querySelector('li.pi[data-item="t2"]'), pt = li?.querySelector('.pt'), why = li?.querySelector('.pwhy'); if (!pt || !why) return null; const p = pt.getBoundingClientRect(), w = why.getBoundingClientRect(); return [p.left, p.top, w.left, w.top]; }); return one !== null; }, { message: 'the reason line reads' }).toBe(true);
      expect(Math.abs(one![3] - one![1])).toBeLessThanOrEqual(1); expect(one![2]).toBeGreaterThan(one![0]); // the reason rides the Title cell's one line, after the title text, never a wrapped second line
    } else {
      await expect.poll(async () => { const s = await spans(blk, 'li.jr', '.err'); return s !== null && s.left > 150; }, { message: 'the error spans beside the detail column' }).toBe(true); // beside the detail column
      await check('["det"]', P.all.filter((l) => l !== 'Detail'), total - 1); // the Job column is flexible: no filler track, the freed room goes into it
      // detail hidden: the whole extras box (error, chip, stale note) hides with the column, nothing spans the row over the other cells
      const jx = await blk.evaluate((el) => { const jx = el.querySelector('li.jr .jx') as HTMLElement | null; return jx ? { w: jx.offsetWidth, o: !!jx.offsetParent } : null; });
      expect(jx).toEqual({ w: 0, o: false });
    }
    // every column that can hide, hidden: the Jobs essential column and its # column (with the cross) stay, the pipeline keeps only its pinned tracks
    const all = P.id === 'jobs' ? ['runnerSource', 'id', 'step', 'det', 'prog', 'dur', 'cost'] : ['ticket', 'status', 'retry', 'prog', 'who', 'title', 'dur'];
    await check(JSON.stringify(all), P.essential ? [P.essential] : [], P.id === 'jobs' ? 2 : 3);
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
    // ArrowDown steps over the disabled box (Jobs), wraps through Reset; Space toggles
    await page.keyboard.press('ArrowDown'); await expect(boxes.nth(1)).toBeFocused();
    await page.keyboard.press('Space'); await expect(boxes.nth(1)).not.toBeChecked();
    await expect(blk.locator('.cb-slot b')).toHaveText('1'); // a hidden column some row fills: the badge counts it (Jobs: Id; Pipelines: Step, now that no box is disabled and Space lands there)
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await expect(pop.locator('.rs')).toBeFocused();
    await page.keyboard.press('ArrowDown'); await expect(boxes.first()).toBeFocused();
    // Reset by keyboard
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
    await expect(blk.locator('.cb-slot b')).toBeHidden();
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
    await blk.locator(foldSel(P.id)).click(); // outside the popover; it also folds the panel, which hides the button
    await expect(pop).toBeHidden(); await expect(btn).toBeHidden();
    await blk.locator(foldSel(P.id)).click(); await expect(btn).toBeVisible();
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

const ALL: Record<string, Record<string, string>> = {
  jobs: { name: '.lab', runnerSource: '.runner-source', id: '.l2 > .id, .l2 > a', step: '.step', det: '.det:not(.sw)', prog: '.prog', dur: '.dur', cost: '.cost' },
  'pipeline:tix': { ticket: '.ptk', status: '.pst', retry: '.prt', prog: '.prog', who: '.pwho', title: '.pt', dur: '.dur' },
};
for (const P of PANELS) {
  const flex = P.id === 'jobs' ? { key: 'det', label: 'Detail' } : { key: 'title', label: 'Title' };
  test(`${P.name}: hiding the flexible column (${flex.label}) leaves the empty columns their width and the freed room at the end; a spanning line stops before the cross`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page);
    await setHidden(page, s.ws, P.id, JSON.stringify([flex.key])); await s.reload();
    await expect(blk.locator(`.ch > .chc[data-col="${flex.key}"]`)).toHaveCount(0);
    const r = await blk.evaluate((el, [m]) => {
      const rows = [...el.querySelectorAll('li.jr')], map = m as Record<string, string>;
      const cs = Object.entries(map).map(([k, sel]) => ({ k, filled: rows.some((row) => [...row.querySelectorAll(sel)].some((c) => (c.textContent ?? '').trim() || c.children.length)), w: (el.querySelector(`.ch > .chc[data-col="${k}"]`) as HTMLElement | null)?.offsetWidth ?? null }));
      const row = rows[0], rr = row.getBoundingClientRect(), last = [...row.querySelectorAll('.l1 > *, .l2 > *')].filter((c) => (c as HTMLElement).offsetWidth && !c.matches('.x, .err, .det')).map((c) => c.getBoundingClientRect().right).sort((a, b) => a - b).at(-1)!;
      const x = el.querySelector('li.jr .x') as HTMLElement | null, lines = [...el.querySelectorAll('li.jr .err, li.jr .det.sw, li.pi .pwhy, li.pi .err')].map((e) => { const b = e.getBoundingClientRect(), row = e.closest('li')!.getBoundingClientRect(), xr = e.closest('li')!.querySelector('.x')?.getBoundingClientRect(); return { right: b.right, row: row.right, x: xr ? xr.left : null, w: b.width }; });
      return { cs, last: last - rr.left, rowW: rr.width, lines, hasX: !!x };
    }, [ALL[P.id]]);
    if (P.id === 'jobs') {
      // the Job column is the flexible one: it takes the freed room, every other column keeps its width
      for (const c of r.cs) if (c.w !== null && c.k !== 'name') expect(c.w, `${c.k} keeps its width`).toBeGreaterThan(0);
      expect(r.cs.find((c) => c.k === 'name')!.w).toBeGreaterThan(400);
    } else {
      for (const c of r.cs) if (!c.filled && c.w !== null) expect(c.w, `${c.k} keeps its width`).toBeGreaterThan(0);
      expect(r.cs.some((c) => !c.filled)).toBe(true);
      expect(r.last).toBeLessThan(r.rowW * 0.8); // the rest of the row is free room, not spread over the columns
    }
    expect(r.lines.length).toBeGreaterThan(0);
    for (const l of r.lines.filter((x) => x.w > 0)) { expect(l.w).toBeGreaterThan(200); if (l.x !== null) expect(l.right).toBeLessThanOrEqual(l.x + 0.5); else expect(l.right).toBeLessThanOrEqual(l.row + 0.5); } // the pipeline's reason sits in the hidden Title cell here: width 0, nothing spans
    if (P.id === 'jobs') for (const l of r.lines) expect(l.w).toBe(0); // the hidden Detail takes its extras with it: no error, no stale note spans the row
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
    await expect.poll(async () => { const ds = await over(blk, P.id === 'jobs' ? JOB : PIPE); return ds !== null && ds.every((d) => d === 0); }, { message: 'the labels sit over their cells' }).toBe(true);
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
  await expect(blk.locator('.ch .cb-slot b')).toBeHidden();
  await expect(pop.locator('.rs')).toBeFocused();
  await page.keyboard.press('Tab'); await expect(pop).toBeHidden();
});

for (const P of PANELS) {
  const flex = P.id === 'jobs' ? 'det' : 'title';
  test(`${P.name}: a saved width on the flexible column keeps the empty columns their width at any panel width`, async ({ page }) => {
    const s = await setup(page), blk = P.block(page);
    await page.evaluate(([k, key]) => localStorage.setItem(k, JSON.stringify({ [key]: 200 })), [`jarvis.cols.${s.ws}.${P.id}`, flex]);
    await s.reload();
    const empties = () => blk.evaluate((el, [m]) => {
      const rows = [...el.querySelectorAll('li.jr')], map = m as Record<string, string>;
      return Object.entries(map).filter(([, sel]) => !rows.some((row) => [...row.querySelectorAll(sel)].some((c) => (c.textContent ?? '').trim() || c.children.length))).map(([k]) => [k, (el.querySelector(`.ch > .chc[data-col="${k}"]`) as HTMLElement | null)?.offsetWidth ?? null]);
    }, [ALL[P.id]]);
    for (const w of [1750, 1100]) {
      await expect.poll(async () => { await page.evaluate((v) => document.documentElement.style.setProperty('--panel-w', `${v}px`), w); return Math.abs((await page.locator('#panels').boundingBox())!.width - w); }).toBeLessThan(40);
      if (P.id === 'jobs') {
        // every Jobs column has a value here: the saved Detail width holds, the flexible Job column takes the rest
        const e = await empties();
        expect(e.every(([, x]) => x === null)).toBe(true); // nothing empty is on screen
        expect(await blk.locator(`.ch > .chc[data-col="${flex}"]`).evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(200);
        expect(await blk.locator('.pn-list').evaluate((el) => parseFloat(getComputedStyle(el).gridTemplateColumns.split(' ')[0]))).toBeGreaterThanOrEqual(213); // the flexible Job column keeps its min (200px track + 13px row pad) and takes the rest
      } else {
        await expect.poll(async () => { const e = await empties(); return e.length > 0 && e.every(([, x]) => x !== null && (x as number) > 0); }, `empty columns at ${w}`).toBe(true);
        expect(await blk.locator(`.ch > .chc[data-col="${flex}"]`).evaluate((e) => (e as HTMLElement).offsetWidth)).toBe(200);
      }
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

// C4: the runner filter changes what the list shows, never the column defaults. A column only another
// runner fills stays visible under the filter, a hand-hidden one keeps its badge, and the picker never
// calls it empty while any row of the workspace fills it.
test('the runner filter leaves the column defaults alone: a column only another runner fills stays visible, a hand-hidden column keeps its badge', async ({ page }) => {
  const a = await jobsWorkspace(page);
  const b = fakeRunnerSource();
  await b.approve(page);
  await onlyRunnerSources(page, () => [a.name, b.name]);
  a.set('fa-1', { state: 'running', label: 'Runner A job', startedAt: new Date().toISOString(), progress: { done: 1, total: 4 } });
  b.set('fb-1', { state: 'running', label: 'Runner B job', startedAt: new Date().toISOString(), step: 'deploy', detail: 'B fills the extra columns', progress: { done: 2, total: 4 }, costUsd: 9.5 });
  await watchRunners(page, a.ws, a.name, ['fa-1']);
  await watchRunners(page, a.ws, b.name, ['fb-1']);
  await page.evaluate(() => localStorage.setItem('jarvis.panel', JSON.stringify({ w: 1100 })));
  await page.reload();
  await open(page, a.wsName);
  const blk = jobsBlock(page);
  await expect(blk.locator('li.jr')).toHaveCount(2);
  const LABELS: Record<string, string> = { step: 'Step', det: 'Detail', cost: 'Cost' };
  for (const [col, label] of Object.entries(LABELS)) await expect(blk.locator(`.ch > .chc[data-col="${col}"]`)).toHaveText(label); // B fills them: no default hiding
  // filter to A: the rows of B leave the list, the columns they fill stay
  await blk.locator('button.jf').click();
  await page.locator('.jf-pop .jf-it').filter({ has: page.locator('.jf-name', { hasText: new RegExp(`^${a.name}$`) }) }).click();
  await expect(blk.locator('li.jr')).toHaveCount(1);
  await expect(blk.locator('li.jr .runner-source')).toHaveText(a.name);
  for (const [col, label] of Object.entries(LABELS)) await expect(blk.locator(`.ch > .chc[data-col="${col}"]`)).toHaveText(label);
  // hand-hide Step (only B fills it): the badge stays while the filter is on, and the picker does not mark it empty
  await blk.locator('.ch .cb').click();
  await expect(popover(page)).toBeVisible();
  const step = popover(page).locator('label', { hasText: 'Step' });
  await expect(step.locator('.hint')).toHaveCount(0);
  await step.locator('input').uncheck();
  await expect(blk.locator('.cb-slot b')).toHaveText('1');
  await expect(blk.locator('.ch > .chc[data-col="step"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // back to All runners: the badge still counts the hidden column its row fills
  await blk.locator('button.jf').click();
  await page.locator('.jf-pop .jf-it').first().click();
  await expect(blk.locator('li.jr')).toHaveCount(2);
  await expect(blk.locator('.cb-slot b')).toHaveText('1');
  expect(await page.evaluate((k) => localStorage.getItem(k), hiddenKey(a.ws, 'jobs'))).toBe(JSON.stringify(['step']));
});

// The free `fields` cells a runner prints become extra Jobs columns, client-side, through the same
// machinery a pipeline's checks use: one column per key of the union of every row's fields,
// first-seen order, at most eight, the raw key the label; no row carries fields, no extra column.
test('jobs: rows with fields get one column per key, first-seen, at most eight; no fields, no extra column', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  const p = await jobsWorkspace(page);
  p.set('a-1', { state: 'running', label: 'A one', startedAt: new Date().toISOString(), fields: { ready: '3/3', zone: 'eu-1' } });
  p.set('a-2', { state: 'running', label: 'A two', startedAt: new Date().toISOString(), fields: { zone: 'us-1', wave: 'blue' } });
  await watchRunners(page, p.ws, p.name, ['a-1', 'a-2']);
  const blk = jobsBlock(page);
  await expect(blk.locator('li.jr')).toHaveCount(2);
  // the empty base columns hide by default; the field columns ride between Detail and Progress
  await expect.poll(async () => labels(blk)).toEqual(['Job', 'Runner', 'Id', 'ready', 'zone', 'wave', 'Time']);
  const one = jobRow(page, p.name, 'a-1'), two = jobRow(page, p.name, 'a-2');
  await expect(one.locator('[data-ck="f-ready"]')).toHaveText('3/3');
  await expect(two.locator('[data-ck="f-ready"]')).toHaveText('-'); // a row without the key shows the dash, like a check without a result
  await expect(one.locator('[data-ck="f-wave"]')).toHaveText('-');
  expect(await one.locator('[data-ck="f-ready"]').evaluate((e) => e.className)).toContain('num'); // 3/3 is numeric: right-aligned like a check column
  expect(await one.locator('[data-ck="f-zone"]').getAttribute('title')).toBe('zone: eu-1'); // the raw key names the value in the title
  // the cells sit under their headers like every column
  const FIELDS = { ...JOB, ready: '[data-ck="f-ready"]', zone: '[data-ck="f-zone"]', wave: '[data-ck="f-wave"]' };
  await expect.poll(async () => { const ds = await over(blk, FIELDS); return ds !== null && ds.every((d) => d === 0); }, { message: 'the field headers sit over their cells' }).toBe(true);
  // the picker lists them in the same order, before Progress, and hides one like any column
  await blk.locator('.ch .cb').click();
  await expect(popover(page).locator('label span:first-of-type')).toHaveText(['Job', 'Runner', 'Id', 'Step', 'Detail', 'ready', 'zone', 'wave', 'Progress', 'Time', 'Cost']);
  await popover(page).locator('label', { hasText: 'zone' }).locator('input').uncheck();
  await expect(blk.locator('.ch > .chc[data-col="f-zone"]')).toHaveCount(0);
  await expect(one.locator('[data-ck="f-zone"]')).toBeHidden();
  await expect(two.locator('[data-ck="f-zone"]')).toBeHidden();
  await popover(page).locator('label', { hasText: 'zone' }).locator('input').check();
  await expect(blk.locator('.ch > .chc[data-col="f-zone"]')).toHaveText('zone');
  await page.keyboard.press('Escape');
  // at most eight: a row with ten keys gets the first eight, first-seen
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k_${i}`, String(i)]));
  p.set('a-3', { state: 'running', label: 'A three', startedAt: new Date().toISOString(), fields: many });
  await watchRunners(page, p.ws, p.name, ['a-3']);
  await expect(blk.locator('li.jr')).toHaveCount(3);
  await expect.poll(async () => labels(blk)).toEqual(['Job', 'Runner', 'Id', 'ready', 'zone', 'wave', 'k_0', 'k_1', 'k_2', 'k_3', 'k_4', 'Time']);
  // no row carries fields any more: the extra columns are gone entirely
  p.set('a-1', { state: 'running', label: 'A one', startedAt: new Date().toISOString() });
  p.set('a-2', { state: 'running', label: 'A two', startedAt: new Date().toISOString() });
  p.set('a-3', { state: 'running', label: 'A three', startedAt: new Date().toISOString() });
  await expect.poll(async () => labels(blk)).toEqual(['Job', 'Runner', 'Id', 'Time']);
  await expect(blk.locator('[data-ck^="f-"]')).toHaveCount(0);
});
