import { test, expect, createWs, open, uniq, addFakeAgent, jobsWorkspace, watchRunners, archivePolling, type Page } from '../helpers.ts';
import { specFile, caller, block, TIX } from '../pipeline/panel-support.ts';
import { parseColor } from '../ux-support.ts';

// Phase 1 style tokens: the token values the whole UI is built on, opaque dialogs, one focus
// ring, the 11px text floor and the panel control sizes.

test.afterEach(({ page }) => archivePolling(page));

test('the design tokens hold their documented values', async ({ page }) => {
  await page.goto('/');
  const vals = await page.evaluate(() => {
    const s = getComputedStyle(document.documentElement);
    const v = (n: string) => s.getPropertyValue(`--${n}`).trim();
    return { bg: v('bg'), surface: v('surface'), raised: v('raised'), selected: v('selected'), line: v('line'), text: v('text'), muted: v('muted'), label: v('label') };
  });
  expect(vals).toEqual({
    bg: '#0a1118',
    surface: '#0e1721',
    raised: '#131e2a',
    selected: '#192735',
    line: '#22364a',
    text: '#d6e6f0',
    muted: '#93a9b9',
    label: '#8aa3b5',
  });
});

test('a dialog is an opaque surface', async ({ page }) => {
  await page.goto('/');
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const dlg = page.locator('#connections');
  await expect(dlg).toBeVisible();
  const bg = await dlg.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(parseColor(bg).a).toBe(1);
});

test('a keyboard-focused button shows the one cyan ring', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const s = getComputedStyle(el);
    return { tag: el.tagName, style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor };
  });
  expect(ring.tag).toBe('BUTTON');
  expect(ring.style).toBe('solid');
  expect(ring.width).toBe('2px');
  expect(parseColor(ring.color)).toEqual({ r: 79, g: 216, b: 255, a: 1 });
});

test('no visible text in the panel or a dialog is smaller than 11px', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('f1', { state: 'running', step: 'step', detail: 'detail line', progress: { done: 1, total: 4 }, costUsd: 1.5 });
  await watchRunners(page, p.ws, p.name, ['f1']);
  await expect(page.locator('#panels section.pn[data-panel="jobs"] li.jr')).toHaveCount(1);
  const floor = (root: string) => page.evaluate((sel) => {
    const out: string[] = [];
    const leafText = (n: Element) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent!.trim());
    for (const n of document.querySelectorAll(`${sel} *`)) {
      if (!leafText(n) || n.getAttribute('aria-hidden') === 'true') continue;
      if (n.getAttribute('aria-label')) continue; // the accessible name is the label, the text is decorative (e.g. the cross buttons)
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || !n.getClientRects().length) continue;
      if (parseFloat(s.fontSize) < 11) out.push(`${n.tagName}.${(n as HTMLElement).className}: ${s.fontSize}`);
    }
    return out;
  }, root);
  expect(await floor('#panel'), (await floor('#panel')).join('\n')).toEqual([]);
  await page.locator('#gear').click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  await expect(page.locator('#connections')).toBeVisible();
  expect(await floor('#connections'), (await floor('#connections')).join('\n')).toEqual([]);
});

test('a focused graph node has no browser outline, its ring turns cyan', async ({ page }) => {
  const name = uniq('nodefocus'), ws = await createWs(page, name);
  await open(page, name);
  await addFakeAgent(page, ws, 'helper');
  await page.reload();
  await open(page, name);
  const node = page.locator('#nodes .node', { hasText: 'helper' });
  await expect(node).toBeVisible();
  // the ring turns cyan on :focus-visible (graph.css), so the node must be focused by a real key.
  // The tab strip legitimately rebuilds whenever anything in its signature changes (workspaces,
  // runner source statuses, refreshTabs in tabs.js) and a rebuild resets focus to the body; on a
  // shared e2e server the sibling specs churn both constantly, so freeze both polls before the walk.
  const wsBody = await (await page.request.get('/api/workspaces')).text();
  const rsBody = await (await page.request.get('/api/runner-sources')).text();
  await page.route('**/api/workspaces', (r) => r.fulfill({ body: wsBody, contentType: 'application/json' }));
  await page.route('**/api/runner-sources', (r) => r.fulfill({ body: rsBody, contentType: 'application/json' }));
  await expect.poll(async () => {
    // a burst of presses per poll tick: a shared-server tab strip runs to forty-plus workspaces, and
    // one press per roundtrip cannot cross it inside the timeout when the host is starved
    for (let i = 0; i < 4 && !(await node.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    return node.evaluate((el) => el === document.activeElement);
  }, { timeout: 30_000, intervals: [100] }).toBe(true); // a fixed 100ms cadence: the default backoff starves a long walk
  const state = await node.evaluate((el) => ({
    focused: el === document.activeElement,
    outline: getComputedStyle(el).outlineStyle,
    ring: getComputedStyle(el.querySelector('.ring')!).stroke,
  }));
  expect(state.focused).toBe(true);
  expect(state.outline).toBe('none');
  expect(state.ring).toBe('rgb(79, 216, 255)');
});

test('graph node status labels carry no stroke halo', async ({ page }) => {
  // the paint-order halo behind .sub/.act was removed on purpose: it must not ride back in on a
  // rebased chain. Computed styles, so any reintroduction path (graph.css or a new sheet) fails.
  const name = uniq('nohalo'), ws = await createWs(page, name);
  await open(page, name);
  await addFakeAgent(page, ws, 'helper');
  await page.reload();
  await open(page, name);
  const node = page.locator('#nodes .node', { hasText: 'helper' });
  await expect(node).toBeVisible();
  const styles = await node.evaluate((el) => {
    const read = (sel: string) => {
      const e = el.querySelector(sel)!;
      const s = getComputedStyle(e);
      return { paintOrder: s.paintOrder, stroke: s.stroke };
    };
    return { sub: read('.sub'), act: read('.act') };
  });
  expect(styles.sub).toEqual({ paintOrder: 'normal', stroke: 'none' });
  expect(styles.act).toEqual({ paintOrder: 'normal', stroke: 'none' });
});

test('panel controls keep their sizes: buttons 24px, the stepper box the same 24px, its buttons 22x22', async ({ page }) => {
  const name = uniq('ctlsize'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('tix', TIX) })).toContain('started tix');
  const b = block(page, 'tix');
  await expect(b).toBeVisible();
  // the whole head tier in one atomic read: the pipeline head rebuilds on every pipeline event while the
  // items run, and separate locator reads can straddle a rebuild and measure a detached control
  const g = await b.evaluate((el) => {
    const r = (sel: string) => el.querySelector(sel)!.getBoundingClientRect();
    const cells = [...el.querySelectorAll('.pn-step-b')].map((x) => x.getBoundingClientRect());
    return { btn: r('.pn-btn'), stepBox: r('.pn-step'), step: cells[0], second: cells[1] };
  });
  expect(g.btn.height).toBeGreaterThanOrEqual(24);
  expect(g.stepBox.height).toBe(24); // the shared control height: flush tops and bottoms with PAUSE and PIPELINES
  // the first cell carries the divider to the label (blocks.css .pn-step-b:first-of-type: one pixel
  // narrower inside the same frame), so its box is 21 while the second cell is the square 22
  expect(g.step.width).toBe(21);
  expect(g.step.height).toBe(22);
  expect(g.second.width).toBe(22);
  expect(g.second.height).toBe(22);
  // every control of the head row shares one top and one bottom edge
  const edges = await b.evaluate((el) => { const rs = [...el.querySelectorAll('.pn-h .pn-btn, .pn-h .pn-step')].map((x) => x.getBoundingClientRect()); return { tops: new Set(rs.map((r) => Math.round(r.top * 10) / 10)).size, bottoms: new Set(rs.map((r) => Math.round(r.bottom * 10) / 10)).size, n: rs.length }; });
  expect(edges.n).toBeGreaterThanOrEqual(3);
  expect(edges.tops).toBe(1);
  expect(edges.bottoms).toBe(1);
});

test('the stepper label reads Pool size in sentence case', async ({ page }) => {
  const name = uniq('steplbl'), ws = await createWs(page, name);
  await open(page, name);
  const call = caller(page, ws);
  expect(await call('pipeline_start', { spec: specFile('tix', TIX) })).toContain('started tix');
  const b = block(page, 'tix');
  await expect(b).toBeVisible();
  await expect(b.locator('.pn-step-l')).toHaveText('Pool size');
  await expect(b.locator('.pn-step-l')).toHaveCSS('text-transform', 'none');
});

test('the tab badges say their meaning in words', async ({ page }) => {
  const p = await jobsWorkspace(page);
  p.set('b1', { state: 'failed', error: 'x' });
  await watchRunners(page, p.ws, p.name, ['b1']);
  const badge = page.locator('#tabs button', { hasText: p.wsName }).locator('.pbadge');
  await expect(badge).toHaveText('✕1');
  await expect(badge).toHaveAttribute('aria-label', 'Jobs: 1 failed');
});
