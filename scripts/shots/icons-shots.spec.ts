// The icons corpus gallery: every icon mechanism of the web UI shot at its surface (the
// dialog close cross of the 32px chrome slot, the toast and panel crosses of the small 16px tier, the
// text crosses of the jobs rows and the connections model rows, the archive group chevron, the
// ask card's dock-to-pill chevron, the Show-mode eye, the tab badge, the data-URI chevron of the
// native select), plus the invariants of the
// icon tiers: one glyph size, slot and actual stroke weight per tier (the svg crosses 1.35-1.4px, the
// text crosses one 24px slot tier), the sizes read from the --icon-* tokens, the cross ink
// centred in its box, and a rule sweep over the icon families for raw hex and sizes the tokens already
// hold. The dots (10/7/6px), the data-URI check marks and the unicode glyphs of the text lines are
// documented in the report, not changed. Not part of `npm run e2e`; the pngs are never referenced by
// docs prose, they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7871 npm run shots:icons
// Writes the shots, manifest-icons.json and icons-report.json into SHOTS_DIR.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, post, patch, uniq, fakeMetricCollector, writeConnections, jobsWorkspace, jobRow, watchRunners, archivePolling, metricsCleanup, tab, say, open, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7871 npm run shots:icons');
// The whole file shares one server, so its tests run one after another and every test cleans up its
// workspaces and collectors (the shared-server pattern of scripts/shots/tooltips-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // icons are small glyphs: every shot of this spec is 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
const offences: { screen: string; rule: string; path: string; detail: string }[] = [];
const add = (screen: string, found: { rule: string; path: string; detail: string }[]) => { for (const f of found) offences.push({ screen, ...f }); };

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
const shot = async (page: Page, name: string, loc?: ReturnType<Page['locator']>, clip?: { x: number; y: number; width: number; height: number }) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  if (clip) await page.screenshot({ path: join(dir!, `${name}.png`), clip });
  else await loc!.screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(name);
};

// One measurement of an icon surface: the slot box, the svg glyph (render, viewBox, stroke-width
// attribute, actual weight = sw * render / viewBox) or the text font. The mockup-round MEASURE, trimmed
// to what the corpus asserts.
const MEASURE = (el: Element) => {
  const cs = (n: Element) => getComputedStyle(n);
  const r = el.getBoundingClientRect();
  const out: Record<string, unknown> = { w: Math.round(r.width), h: Math.round(r.height) };
  const svg = (el.tagName === 'svg' ? el : el.querySelector('svg')) as SVGElement | null;
  if (svg) {
    const s = svg.getBoundingClientRect();
    out.glyph = Math.round(s.width);
    const vb = (svg as unknown as { viewBox?: { baseVal: { width: number } } }).viewBox?.baseVal;
    out.vb = vb?.width ?? 0;
    let sw: number | null = null;
    for (const n of [svg, ...Array.from(svg.querySelectorAll('*'))]) {
      const a = n.getAttribute('stroke-width');
      if (a) sw = Number.parseFloat(a);
    }
    if (sw == null) sw = Number.parseFloat(cs(svg).strokeWidth);
    out.sw = sw;
    out.actual = out.vb ? Math.round((sw as number) * s.width / (out.vb as number) * 100) / 100 : sw;
  }
  if (!svg) out.fs = cs(el.tagName === 'BUTTON' ? el : (el.querySelector('button') ?? el)).fontSize;
  return out;
};
const measure = (loc: ReturnType<Page['locator']>) => loc.evaluate(MEASURE) as Promise<Record<string, unknown>>;

// The ink-centre probe of e2e/server/cross-buttons.spec.ts: screenshot the box, find the pixels unlike
// its own background inside a 3px inset, and return the ink centre minus the box centre in bitmap px
// (the shots are 4x, so the 0.5 CSS px tolerance of the e2e probe is 2 bitmap px here).
const inkOffset = async (page: Page, loc: ReturnType<Page['locator']>) => {
  await loc.evaluate((e) => (e as HTMLElement).style.setProperty('opacity', '1', 'important'));
  await page.mouse.move(0, 0);
  const png = (await loc.screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, ref = [d[4 * (3 * c.width + 3)], d[4 * (3 * c.width + 3) + 1], d[4 * (3 * c.width + 3) + 2]];
    let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
    for (let y = 3; y < c.height - 3; y++) for (let x = 3; x < c.width - 3; x++) {
      const i = 4 * (y * c.width + x);
      if (Math.abs(d[i] - ref[0]) + Math.abs(d[i + 1] - ref[1]) + Math.abs(d[i + 2] - ref[2]) > 60) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    }
    return { found: x1 > 0, dx: (x0 + x1) / 2 - c.width / 2, dy: (y0 + y1) / 2 - c.height / 2 };
  }, png);
};

// The computed value of one design token, read through a throwaway probe element (the connstyle pattern).
const tok = (page: Page, name: string) => page.evaluate((v) => {
  const d = document.createElement('div');
  d.style.width = v;
  document.body.append(d);
  const c = getComputedStyle(d).width;
  d.remove();
  return c;
}, `var(${name})`);

test.afterEach(async ({ page }) => {
  await metricsCleanup(page);
  await archivePolling(page);
});

// icons-dlg-cross-2: the dialog close cross, the one 32px chrome slot left since the old gear button
// became the SETTINGS text label (a .pn-btn of the toolbar tier, covered by the labels corpus).
test('icons-dlg-cross-2: the dialog close cross', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.locator('#tabs button[title="New workspace"]').click();
  const dlg = page.locator('#newws');
  await expect(dlg).toBeVisible();
  const x = dlg.locator('.dlg-x');
  const m = await measure(x);
  expect([m.w, m.h], 'the cross slot is the square 32px frame').toEqual([32, 32]);
  expect(m.glyph, 'the cross glyph is the 18px tier').toBe(18);
  expect(m.sw, 'the cross keeps its pinned 1.8 stroke').toBe(1.8);
  expect(m.actual, 'the actual stroke weight of the 32px tier').toBe(1.35);
  const ink = await inkOffset(page, x);
  expect(ink.found, 'the cross ink is visible').toBe(true);
  expect(Math.abs(ink.dx), 'the cross ink centred, x').toBeLessThanOrEqual(2);
  expect(Math.abs(ink.dy), 'the cross ink centred, y').toBeLessThanOrEqual(2);
  await shot(page, 'icons-dlg-cross-2', dlg.locator('.dlg-head'));
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

// icons-toast-cross-3: the toast cross, one of the two small svg crosses the mockup round unified at a
// 16px glyph in a 28px slot with a 1.2 stroke (an actual weight of 1.37px, inside the 1.35-1.4 tier).
test('icons-toast-cross-3: the toast cross', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.evaluate("import('/js/util/toast.js').then((m) => m.toast('icons: the toast cross'))");
  const toast = page.locator('#toast');
  await expect(toast).toHaveClass(/show/);
  const x = page.locator('#toastClose');
  const m = await measure(x);
  expect([m.w, m.h], 'the toast cross slot is the square 28px frame').toEqual([28, 28]);
  expect(m.glyph, 'the small cross glyph is the 16px tier').toBe(16);
  expect(m.sw, 'the small cross stroke is 1.2 at the 16px render').toBe(1.2);
  expect(m.actual, 'the actual stroke weight sits in the 1.35-1.4 tier').toBe(1.37);
  await expect(x.locator('svg')).toHaveAttribute('width', '16'); // the markup attributes follow the render
  await expect(x.locator('svg')).toHaveAttribute('height', '16');
  await expect(x.locator('svg path')).toHaveAttribute('stroke-width', '1.2');
  const ink = await inkOffset(page, x);
  expect(ink.found, 'the cross ink is visible').toBe(true);
  expect(Math.abs(ink.dx), 'the cross ink centred, x').toBeLessThanOrEqual(2);
  expect(Math.abs(ink.dy), 'the cross ink centred, y').toBeLessThanOrEqual(2);
  await shot(page, 'icons-toast-cross-3', toast);
  await x.click();
  await expect(toast).not.toHaveClass(/show/);
});

// icons-jobs-cross-5, icons-panel-cross-4, icons-tab-badge-9: one jobs scene holds the text cross of the
// rows (the 24px text-cross slot), the side-panel cross (the second small svg cross: the slot grew
// to the symmetric 28x28 of the toast, the panel header grew 4px with it) and the tab badge (the 11px
// --fs-min tier the token round folded).
test('icons-jobs-cross-5, icons-panel-cross-4, icons-tab-badge-9: the row cross, the panel cross, the tab badge', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  p.set('run-1', { state: 'running', startedAt: new Date().toISOString() }); // a running row keeps the jobs section open: an all-done panel folds itself (jobs.js)
  p.set('done-1', { state: 'done', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() });
  await watchRunners(page, p.ws, p.name, ['run-1', 'done-1']);
  const row = jobRow(page, p.name, 'done-1');
  await expect(row).toBeVisible({ timeout: 15_000 });
  // the text cross of the rows: the 24px slot, the glyph at the 18px tier (sized to fill the box,
  // the frame on all four sides, the house radius)
  const xb = row.locator('.xb');
  const bm = await measure(xb);
  expect([bm.w, bm.h], 'the row cross slot is 24px').toEqual([24, 24]);
  expect(bm.fs, 'the row cross glyph fills its slot').toBe('18px');
  const xInk = await inkOffset(page, xb);
  expect(xInk.found, 'the cross ink is visible').toBe(true);
  expect(Math.abs(xInk.dx), 'the row cross ink centred, x').toBeLessThanOrEqual(2);
  expect(Math.abs(xInk.dy), 'the row cross ink centred, y').toBeLessThanOrEqual(2);
  // the frame keeps its full box: the wide-grid cell rule clips every .l1 child and the 24px cross
  // is taller than its cell, so the cell must clip nothing (overflow: visible on .jr .x, jobs.css)
  const xCell = row.locator('.x');
  await expect(xCell, 'the cell clips nothing of the taller framed cross').toHaveCSS('overflow', 'visible');
  const xbB = (await xb.boundingBox())!, xB = (await xCell.boundingBox())!;
  expect(xbB.height, 'the framed cross rides past the shorter cell, its top and bottom sides stay painted').toBeGreaterThan(xB.height);
  await shot(page, 'icons-jobs-cross-5', row);
  // the side panel opens on the core click; its header carries the second small svg cross
  await page.locator('#core').click({ force: true });
  const pclose = page.locator('#pclose');
  await expect(pclose).toBeVisible();
  const pm = await measure(pclose);
  expect([pm.w, pm.h], 'the panel cross slot is the symmetric 28px frame of the toast').toEqual([28, 28]);
  expect(pm.glyph, 'the panel cross glyph joins the toast at 16px').toBe(16);
  expect(pm.sw, 'the panel cross stroke is 1.2 at the 16px render').toBe(1.2);
  expect(pm.actual, 'the actual stroke weight sits in the 1.35-1.4 tier').toBe(1.37);
  const head = page.locator('#panel header');
  const hh = await head.evaluate((e) => Math.round(e.getBoundingClientRect().height));
  expect(hh, 'the header row grew to the 28px slot plus its 8px paddings and 1px rule').toBe(45);
  const pInk = await inkOffset(page, pclose);
  expect(pInk.found, 'the cross ink is visible').toBe(true);
  expect(Math.abs(pInk.dx), 'the panel cross ink centred, x').toBeLessThanOrEqual(2);
  expect(Math.abs(pInk.dy), 'the panel cross ink centred, y').toBeLessThanOrEqual(2);
  await shot(page, 'icons-panel-cross-4', head);
  // closing the panel leaves the tab badge: the 11px --fs-min tier of the token round
  await pclose.click();
  await expect(pclose).toBeHidden();
  const badge = tab(page, p.wsName).locator('.pbadge');
  await expect(badge).toHaveText('▶1'); // the running row of the scene: the active badge, the same --fs-min tier as ✕1
  await expect(badge).toHaveCSS('font-size', await tok(page, '--fs-min'));
  await shot(page, 'icons-tab-badge-9', tab(page, p.wsName));
});

// icons-conn-cross-6: the connections model row holds the remove cross of the text-cross tier (the
// var(--icon-box-sm) box riding the global 600 12px button font, the 1px glyph nudge kept) beside the
// two capability chips (Q1 A), text buttons of the preset-chip box: mono 12.5px, lit = cyan.
test('icons-conn-cross-6: the connections model-remove cross and the capability chips', async ({ page }) => {
  test.setTimeout(120_000);
  writeConnections([{ id: 'icons-gw', name: 'Icons gateway', baseUrl: 'https://llm.example.com', apiKey: 'sk-icons-corpus-0123456789abcd', harness: 'claude-code', effortMap: {}, models: [
    { id: 'qwen3-max', capabilities: { vision: false, websearch: false } },
    { id: 'vision-model', capabilities: { vision: true, websearch: false } },
  ] }]);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  const dlg = page.locator('#connections');
  await expect(dlg).toBeVisible();
  await dlg.locator('.cd-row', { hasText: 'Icons gateway' }).click();
  const del = dlg.locator('.cf-mdel').first();
  await expect(del).toBeVisible();
  const m = await measure(del);
  expect(m.h, 'the model-remove cross joins the row-cross tier at a 24px slot').toBe(24);
  expect(m.fs, 'the model-remove cross rides the global 12px button font, one tier with the row cross').toBe('12px');
  const ink = await inkOffset(page, del);
  expect(ink.found, 'the cross ink is visible').toBe(true);
  expect(Math.abs(ink.dx), 'the remove cross ink centred, x').toBeLessThanOrEqual(2);
  expect(Math.abs(ink.dy), 'the remove cross ink centred, y (the 1px nudge holds)').toBeLessThanOrEqual(2);
  // the capability chips of the second row (the vision one): three text chips (vision, web, think),
  // lit = on, riding the preset-chip box of the mono 12.5px tier; the capabilities line sits below the
  // fields, its Capabilities caption first at the grid start, all three chips horizontal after it
  const visRow = dlg.locator('.cf-model').nth(1);
  const chips = visRow.locator('.cf-caps .cf-chip');
  await expect(chips).toHaveCount(3);
  await expect(chips.nth(0)).toHaveText('vision');
  await expect(chips.nth(0)).toHaveClass(/on/); // lit = cyan
  await expect(chips.nth(0)).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(chips.nth(0)).toHaveCSS('font-size', '12.5px');
  await expect(chips.nth(1)).not.toHaveClass(/on/); // dim = off
  await shot(page, 'icons-conn-cross-6', visRow);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

// icons-select-chevron-10: the native select of the Runners settings carries the data-URI chevron
// (10x6, the --muted stroke), the geometry the archive chevron joined in the mockup round; the one
// URI rides the --chevron token, its hex baked in: a data-URI cannot read CSS variables.
test('icons-select-chevron-10: the native select chevron', async ({ page }) => {
  test.setTimeout(120_000);
  const p = await jobsWorkspace(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.evaluate(async (id) => {
    const w = (await (await fetch('/api/workspaces')).json()).workspaces.find((x: any) => x.id === id);
    (window as any).openRunnerSources(w);
  }, p.ws);
  const runners = page.locator('#runners');
  await expect(runners).toBeVisible();
  await runners.locator(`.md-row[data-name="${p.name}"]`).click();
  const detail = runners.locator('.md-detail');
  await detail.getByRole('tab', { name: 'Settings' }).click();
  const keep = detail.locator('select[aria-label="Keep logs"]');
  await expect(keep).toBeVisible();
  const bg = await keep.evaluate((e) => getComputedStyle(e).backgroundImage);
  expect(bg, 'the select paints the data-URI chevron').toContain('data:image/svg+xml');
  expect(bg, 'the chevron svg carries its 10x6 intrinsic size').toContain("width='10' height='6'");
  const b = (await keep.boundingBox())!;
  await shot(page, 'icons-select-chevron-10', undefined, { x: Math.max(0, b.x - 260), y: b.y - 12, width: b.width + 320, height: b.height + 24 });
  await page.keyboard.press('Escape');
  await expect(runners).toBeHidden();
});

// icons-eye-8: the Show-mode eye, the one svg icon whose stroke the mockup round raised to an actual
// 1.4px (the 1.4 attribute at the 16px render of the 16 viewBox).
test('icons-eye-8: the Show-mode eye', async ({ page }) => {
  test.setTimeout(120_000);
  const p = await jobsWorkspace(page);
  const col = fakeMetricCollector();
  await col.approve(page);
  col.set([{ id: 'load', label: 'Load', value: 5 }]);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws: p.ws, metricCollectors: [col.name] })).ok()).toBe(true);
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(async () => ((await (await page.request.get(`/api/metric-collectors/metrics?name=${col.name}`)).json()) as unknown[]).length, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Metric collectors…' }).click();
  const collectors = page.locator('#collectors');
  await expect(collectors).toBeVisible();
  await collectors.locator(`.md-row[data-name="${col.name}"]`).click();
  await collectors.getByRole('tab', { name: 'Show Mode' }).click();
  const eyeRow = collectors.locator('.sm-row').first();
  const eye = eyeRow.locator('.sm-eye');
  await expect(eye).toBeVisible({ timeout: 20_000 });
  const m = await measure(eye);
  expect(m.glyph, 'the eye glyph is the 16px tier').toBe(16);
  expect(m.sw, 'the eye stroke is 1.4 at the 16px render').toBe(1.4);
  expect(m.actual, 'the actual stroke weight sits in the 1.35-1.4 tier').toBe(1.4);
  await expect(eye.locator('svg')).toHaveCSS('position', 'static'); // base.css fixes every bare svg to the viewport without it
  await expect(eye.locator('svg path').first()).toHaveAttribute('stroke-width', '1.4');
  await shot(page, 'icons-eye-8', eyeRow);
  await page.keyboard.press('Escape');
  await expect(collectors).toBeHidden();
});

// icons-ask-dock-11: the ask card's dock-to-pill chevron, the collapse glyph of the Questions head. The
// mdview fold pattern riding the 32px chrome tier: the var(--icon-box) seat beside the close cross, the
// var(--icon-md) glyph at the 2.4 stroke of the mdview fold (the down fold the window makes), the ink
// centred in its box.
test('icons-ask-dock-11: the ask dialog dock-to-pill chevron', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const name = uniq('icons-ask');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"ls"}'); // the session's first live ask opens the card
  const dlg = page.locator('#askDlg');
  await expect(dlg).toBeVisible();
  const pane = dlg.locator('.ask-pane:not([hidden])');
  await expect(pane).toContainText('arbiter wants Bash');
  const dock = dlg.locator('#askDock');
  const m = await measure(dock);
  expect([m.w, m.h], 'the dock seat is the square 32px frame').toEqual([32, 32]);
  expect(m.glyph, 'the dock chevron joins the 18px tier of the chrome slots').toBe(18);
  expect(m.sw, 'the dock chevron carries the 2.4 stroke of the mdview fold').toBe(2.4);
  expect(m.actual, 'the actual stroke weight of the 32px tier').toBe(1.8);
  await expect(dock.locator('svg path')).toHaveAttribute('d', 'M6 9l6 6 6-6'); // the fold points down: the card folds down to the pill
  await expect(dock.locator('svg')).toHaveCSS('position', 'static'); // base.css fixes every bare svg to the viewport without it
  await expect(dock).toHaveCSS('width', await tok(page, '--icon-box'));
  await expect(dock.locator('svg')).toHaveCSS('width', await tok(page, '--icon-md'));
  const ink = await inkOffset(page, dock);
  expect(ink.found, 'the chevron ink is visible').toBe(true);
  expect(Math.abs(ink.dx), 'the chevron ink centred, x').toBeLessThanOrEqual(2);
  expect(Math.abs(ink.dy), 'the chevron ink centred, y').toBeLessThanOrEqual(2);
  await shot(page, 'icons-ask-dock-11', dlg.locator('.dlg-head'));
  await pane.getByRole('button', { name: 'ALLOW' }).click();
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0); // answered: no pane, no pill left for the later tests
});

// icons-archive-chevron-7: the archive group chevron, the svg the mockup round moved onto the select
// chevron geometry (the path M6 9l6 6-6 6, a 2.4 stroke, an actual weight of 1.4px) and the last icons
// shot: the test archives its workspaces, so it runs after every other scene.
test('icons-archive-chevron-7: the archive group chevron', async ({ page }) => {
  test.setTimeout(180_000);
  const a1 = await createWs(page, uniq('icons-arch'));
  const a2 = await createWs(page, uniq('icons-arch'));
  expect((await post(page, '/api/workspaces/archive', { ws: a1 })).ok()).toBe(true);
  expect((await post(page, '/api/workspaces/archive', { ws: a2 })).ok()).toBe(true);
  await page.goto('/'); // reboot the client with the archived count: the menu item is built from it at gear click
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const archItem = page.getByRole('menuitem', { name: 'Archived workspaces…' });
  await expect.poll(() => archItem.isEnabled(), { timeout: 15_000 }).toBe(true); // the item stays disabled until the client's archived count poll lands
  await archItem.click();
  const archived = page.locator('#archived');
  await expect(archived).toBeVisible();
  const head = archived.locator('#archivedList .agh').first();
  await expect(head).toBeVisible();
  const svg = head.locator('svg');
  const m = await measure(head);
  expect(m.glyph, 'the chevron glyph is the 14px tier').toBe(14);
  expect(m.sw, 'the chevron stroke is 2.4 at the 14px render').toBe(2.4);
  expect(m.actual, 'the actual stroke weight sits in the 1.35-1.4 tier').toBe(1.4);
  await expect(svg.locator('path')).toHaveAttribute('d', 'M6 9l6 6-6 6'); // the select-chevron geometry
  await expect(svg).toHaveCSS('transform', 'none'); // the collapsed group points right
  await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(svg).not.toHaveCSS('transform', 'none'); // the open group rotates the chevron
  await head.click();
  await expect(svg).toHaveCSS('transform', 'none');
  await shot(page, 'icons-archive-chevron-7', head);
  await page.keyboard.press('Escape');
  await expect(archived).toBeHidden();
});

// The rule sweep: the icon selector families carry no raw hex colour, and every glyph size, slot and font
// reads from the --icon-*/--fs tokens, with the documented raw geometry whitelisted by exact key (the
// cross slots ride --icon-box-lg/--icon-box-sm; the 3px eye padding and the badge insets are the
// family's own geometry).
test('the icon rules carry no raw hex colours and no raw sizes outside the tokens and the documented slots', async ({ page }) => {
  const fams: [string, RegExp][] = [
    ['dlgkit.css', /dialog \.dlg-x/],
    ['panel.css', /(#pclose svg|#toastClose svg|#panel header #pclose)/],
    ['status.css', /#toastClose/],
    ['archived.css', /#archivedList \.agh svg/],
    ['metric-collectors.css', /\.sm-eye/],
    ['connections.css', /\.cf-mdel/],
    ['runners.css', /\.pbadge/],
    ['jobs.css', /\.xb/],
    ['composer.css', /#askDlg \.ask-dock/],
  ];
  const OK = new Set([
    'dlgkit.css dialog .dlg-x padding 0',
    'composer.css #askDlg .ask-dock padding 0',
    'panel.css #panel header #pclose padding 0',
    'status.css #toast #toastClose padding 0',
    'metric-collectors.css .sm-eye padding 3px',
    'connections.css .cf-mdel padding 0',
    'runners.css .pbadge padding 0 5px',
    'jobs.css #panels .jr .xb padding 1px 0 0',
  ]);
  const found: string[] = [];
  for (const [f, re] of fams) {
    const css = ((await (await page.request.get(`/css/${f}`)).text())).replace(/\/\*[\s\S]*?\*\//g, ''); // comments carry no rules
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = m[1].trim().split('\n').at(-1)!.trim();
      if (!re.test(sel)) continue;
      for (const h of m[2].matchAll(/#[0-9a-fA-F]{3,8}\b/g)) found.push(`${f}: ${sel} carries the raw hex ${h[0]}`);
      for (const d of m[2].matchAll(/^\s*(width|height|min-height|padding|font-size)\s*:\s*([^;]+);/gm)) {
        const key = `${f} ${sel} ${d[1]} ${d[2].trim()}`;
        const val = d[2].trim();
        if (OK.has(key) || /^var\(/.test(val)) continue;
        found.push(`${f}: ${sel} writes ${d[1]} ${val} outside the icon tokens and the documented slots`);
      }
    }
  }
  expect(found).toEqual([]);
});

// The report: the audit found no offence, every gallery png exists and is non-trivially sized, and the
// corpus map lands in manifest-icons.json and icons-report.json.
const SHOTS = ['icons-dlg-cross-2', 'icons-toast-cross-3', 'icons-panel-cross-4', 'icons-jobs-cross-5', 'icons-conn-cross-6', 'icons-select-chevron-10', 'icons-eye-8', 'icons-ask-dock-11', 'icons-archive-chevron-7', 'icons-tab-badge-9'];
const CORPUS = [
  { surface: '.dlg-x', tier: 'the 32px chrome slot: an 18px glyph (var(--icon-md) in var(--icon-box)) at a 1.8 stroke, an actual weight of 1.35px', shot: 'icons-dlg-cross-2' },
  { surface: '#toastClose + #pclose', tier: 'the small svg crosses: a 16px glyph (var(--icon-sm)) in the 28px var(--icon-box-lg) slots at a 1.2 stroke, an actual weight of 1.37px; the panel slot is the symmetric 28x28 of the toast since the mockup round', shot: 'icons-toast-cross-3, icons-panel-cross-4' },
  { surface: '.xb + .cf-mdel', tier: 'the text crosses: one slot tier, var(--icon-box-sm); the jobs cross fills its box at the 18px glyph tier of the dialog close cross, the connections cross rides the global 600 12px button font with its 1px glyph nudge', shot: 'icons-jobs-cross-5, icons-conn-cross-6' },
  { surface: '.agh svg', tier: 'the archive chevron: a 14px glyph (var(--icon-xs)) on the select-chevron path at a 2.4 stroke, an actual weight of 1.4px', shot: 'icons-archive-chevron-7' },
  { surface: '#askDock', tier: 'the ask card dock-to-pill chevron: an 18px glyph (var(--icon-md)) in the 32px var(--icon-box) seat at a 1.8 stroke, an actual weight of 1.35px, the mdview fold pattern beside the close cross', shot: 'icons-ask-dock-11' },
  { surface: '.sm-eye svg', tier: 'the Show-mode eye: a 16px glyph (var(--icon-sm)) at a 1.4 stroke, an actual weight of 1.4px', shot: 'icons-eye-8' },
  { surface: '.pbadge', tier: 'the tab badge: the 11px --fs-min tier (a text glyph, the font is the only size)', shot: 'icons-tab-badge-9' },
  { surface: 'select data-URI', tier: 'the one URI per glyph rides the --chevron token: the 10x6 select chevron strokes the --muted hex; a data-URI cannot read a CSS variable, so the hex stays baked, a mask swap would be a restyle', shot: 'icons-select-chevron-10' },
  { surface: 'the unicode line glyphs and the css dots', tier: 'documented, not tokenised: the log prefixes, the stepper and grip glyphs ride their line font tiers, the 10/7/6px dots stay raw (the loading spec whitelists them by raw key)', shot: 'none' },
];
test('the report: the audit is clean and the gallery is complete', async () => {
  const missing = SHOTS.filter((n) => !taken.includes(n));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
  expect(offences, offences.map((o) => `${o.rule}: ${o.detail}`).join('; ')).toEqual([]);
});
test.afterAll(() => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-icons.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'icons-report.json'), `${JSON.stringify({ shots: SHOTS, corpus: CORPUS, offenceCount: offences.length, offences }, null, 2)}\n`);
});
