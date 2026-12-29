// The tooltips corpus gallery: every live painted tooltip surface of the web UI (the panel divider's
// row-count tip while a zone is dragged, the connections dialog's cache card below and above its row,
// the metrics sparkline's value tip with its guide line, the jobs row's start stamp under the row)
// shot side by side, plus the invariants of the
// tooltip tiers: the light bubble paint of the drag and sparkline tips reads from the --tip-bg/--tip-ink
// tokens at one shared size (--fs-caption), the cache card paints from --raised/--line like every
// popover, one padding per family, radius from --radius, pointer-events none everywhere, and the native
// title hints (OS-rendered, never in a png) pinned as DOM invariants instead. The dead #tip markup this
// corpus once swept is deleted. Not part of `npm run e2e`; the pngs are never referenced by docs
// prose, they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=7851 npm run shots:tooltips
// Writes the shots, manifest-tooltips.json and tooltips-report.json into SHOTS_DIR.
import { createServer, type Server } from 'node:http';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, writeConnections, fakeMetricCollector, metricsWorkspace, metricsCleanup, metricsBlock, metricCard, archivePolling, jobsWorkspace, jobsBlock, watchRunners, callTool, tab, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=7851 npm run shots:tooltips');

// The whole file shares one server, so its tests run one after another and every test cleans up its
// workspaces and collectors (the shared-server pattern of scripts/shots/popovers-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // tooltips are small painted cards: every shot of this spec is 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

const taken: string[] = [];
const offences: { screen: string; rule: string; path: string; detail: string }[] = [];
const add = (screen: string, found: { rule: string; path: string; detail: string }[]) => { for (const f of found) offences.push({ screen, ...f }); };

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered card.
const shot = async (page: Page, name: string) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(name);
};
// A page screenshot clipped to the union of two boxes with a margin, the popovers clip pattern.
const clip2 = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }, m = 12) => {
  const x = Math.min(a.x, b.x) - m, y = Math.min(a.y, b.y) - m;
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) + m - x, height: Math.max(a.y + a.height, b.y + b.height) + m - y };
};
// The computed value of one design token, read through a throwaway probe element (the connstyle pattern).
const tok = (page: Page, name: string) => page.evaluate((v) => {
  const d = document.createElement('div');
  d.style.backgroundColor = v;
  document.body.append(d);
  const c = getComputedStyle(d).backgroundColor;
  d.remove();
  return c;
}, `var(${name})`);

test.afterEach(async ({ page }) => {
  await metricsCleanup(page);
  await archivePolling(page);
});

// The tier invariants of one open tooltip, asserted in the DOM on the live element. `fam` names the
// family for the report, `want` pins the paint (background and text colour token names), `pad` the one
// padding of the tier. Every family is pointer-events none: a tooltip never steals the hover.
const TIP_AUDIT = (el: Element, cfgJson: string) => {
  const cfg = JSON.parse(cfgJson) as { fam: string; bg: string; fg: string; pad: string; z?: number; pos: string };
  const out: { rule: string; path: string; detail: string }[] = [];
  const cs = getComputedStyle(el);
  const probe = (prop: string, val: string) => { const d = document.createElement('div'); d.style.setProperty(prop, val); document.body.append(d); const v = String(getComputedStyle(d)[prop as never]); d.remove(); return v; };
  const paint = (name: string, prop: string, token: string) => {
    const read = { 'background-color': cs.backgroundColor, color: cs.color }[prop];
    if (read !== probe(prop, `var(${token})`))
      out.push({ rule: `the ${cfg.fam} paint reads from the tokens`, path: name, detail: `${prop} ${read} is not var(${token})` });
  };
  if (cs.position !== cfg.pos) out.push({ rule: 'the position tier of the family', path: cfg.fam, detail: `position ${cs.position}, expected ${cfg.pos}` });
  if (cs.pointerEvents !== 'none') out.push({ rule: 'a tooltip never takes the pointer', path: cfg.fam, detail: `pointer-events ${cs.pointerEvents}` });
  if (cfg.z !== undefined && Number(cs.zIndex) !== cfg.z) out.push({ rule: 'the pinned z-index of the family', path: cfg.fam, detail: `z-index ${cs.zIndex}, expected ${cfg.z}` });
  if (cs.padding !== cfg.pad) out.push({ rule: 'one padding per tooltip tier', path: cfg.fam, detail: `padding ${cs.padding}, expected ${cfg.pad}` });
  if (cs.borderRadius !== probe('border-radius', 'var(--radius)')) out.push({ rule: 'the shared radius token', path: cfg.fam, detail: `border-radius ${cs.borderRadius} is not var(--radius)` });
  paint(cfg.fam, 'background-color', cfg.bg);
  paint(cfg.fam, 'color', cfg.fg);
  return out;
};
const tipAudit = (loc: ReturnType<Page['locator']>, cfg: { fam: string; [k: string]: unknown }) => loc.evaluate(TIP_AUDIT, JSON.stringify(cfg)).then((found) => add(cfg.fam, found));

// The seeded connection of the connections tests: three models with pricing, so every row carries the
// cache-read cell the card opens over (the states-shots sample shape).
const KEY = 'sk-shots-tooltips-0123456789abcd';
const MODELS = [1, 2, 3].map((i) => ({ id: `chat-${i}`, capabilities: { vision: false }, contextWindow: 200000, pricing: { inputUsdPerMtok: 0.5, outputUsdPerMtok: 2 } }));
const GATEWAY = { id: 'shots-tips', name: 'Tips gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS };
type Hit = { model?: string; auth?: string };

// A fake gateway: answers POST /v1/messages for every asked model, echoing it and reporting the two
// cache token counts; 401 on a wrong bearer key (the states-shots pattern).
async function gateway() {
  const hits: Hit[] = [];
  const srv: Server = createServer((req, res) => {
    let b = '';
    req.on('data', (x) => (b += x)).on('end', () => {
      const j = (() => { try { return JSON.parse(b); } catch { return {}; } })();
      hits.push({ model: j.model, auth: req.headers.authorization });
      if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'invalid key' } }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: j.model, content: [{ type: 'text', text: 'ok' }], usage: { cache_creation_input_tokens: 5, cache_read_input_tokens: 2 } }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}`, hits, close: () => srv.close() };
}

// The panel divider tip: the row-count bubble that follows the pointer while a zone is dragged
// (blocks.css .pn-tip, a fixed light bubble). The drag is the state, so the shot is taken with the
// button held. Its sibling native hints on the same surface (the grip's own title, the fold toggle's
// full-text title) are pinned here too: the OS renders them, a png cannot show them.
test('tooltips-panels-drag-1: the row-count bubble of a dragged zone divider', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  for (const id of ['t1', 't2', 't3', 't4', 't5', 't6']) p.set(id, { state: 'running', step: 'step', progress: { done: 1, total: 4 }, costUsd: 1 });
  await watchRunners(page, p.ws, p.name, ['t1', 't2', 't3', 't4', 't5', 't6']);
  await expect(jobsBlock(page).locator('li.jr')).toHaveCount(6, { timeout: 15_000 });
  const grip = jobsBlock(page).locator('.pn-grip');
  await expect(grip).toHaveAttribute('title', 'Drag to resize, double-click to reset'); // the native hint of the divider itself
  await expect(tab(page, p.wsName)).toHaveAttribute('title', new RegExp(`^${p.wsName} · no project folder · \\$0\\.00 / \\$[\\d.]+ · right-click for actions$`)); // the workspace tab's native hint: name, project, cost, ceiling
  await expect(jobsBlock(page).locator('.pn-tog').first()).not.toHaveAttribute('title', ''); // the fold toggle carries the full summary text
  const g = (await grip.boundingBox())!;
  const mx = g.x + g.width / 2, my = g.y + g.height / 2 + 40; // drag down 40px: the bubble counts the rows the taller zone shows
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(mx, my, { steps: 4 });
  const tip = page.locator('.pn-tip');
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(/^\d+ rows?$/);
  const box = (await tip.boundingBox())!;
  expect(Math.abs(box.y - (my - 30))).toBeLessThanOrEqual(2); // the bubble rides 30px above the pointer, 14px right of it
  expect(Math.abs(box.x - (mx + 14))).toBeLessThanOrEqual(2);
  await tipAudit(tip, { fam: 'pn-tip', bg: '--tip-bg', fg: '--tip-ink', pad: '4px 10px', z: 6, pos: 'fixed' });
  await expect(tip).toHaveCSS('font-size', '14px'); // both light bubbles ride --fs-caption, the unify of the old 15px/14px pair
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(dir!, 'tooltips-panels-drag-1.png'), clip: clip2(g, box) });
  taken.push('tooltips-panels-drag-1');
  await page.mouse.up();
  await expect(tip).toHaveCount(0); // the drag ends: the bubble goes
  await grip.dblclick(); // back to the auto height: nothing of the drag survives the cleanup
  await expect.poll(async () => jobsBlock(page).locator('.pn-body').evaluate((e) => e.style.height === '')).toBe(true);
});

// The connections dialog cache card (connections.css .cf-tip, the F1-tooltip mockup): a painted card
// under the hovered cache-read cell, opened by hover or keyboard focus, never a native title. The
// first shot holds the hover below the row; the second parks the form so the last row sits at the
// bottom edge and the card flips above it (the .up tier).
test('tooltips-conn-hover-2, tooltips-conn-flip-3: the cache card below and above its row', async ({ page }) => {
  test.setTimeout(120_000);
  writeConnections([GATEWAY]);
  const gw = await gateway();
  try {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Connections…' }).click();
    const dlg = page.locator('#connections');
    await expect(dlg).toBeVisible();
    await dlg.locator('.cd-row', { hasText: 'Tips gateway' }).click();
    await dlg.getByLabel('Base URL').fill(gw.url);
    await dlg.getByLabel('API key').fill(KEY);
    await dlg.getByRole('button', { name: 'TEST CONNECTION' }).click();
    await expect(dlg.locator('.cf-tres')).toHaveText('OK: 3 models');
    await expect(dlg.locator('.cf-mres')).toHaveCount(3);
    const cache = dlg.getByLabel('Cache read price, USD per million tokens');
    const tip = dlg.locator('.cf-tip.open');
    // below the hovered row, over the rows after it, never a native title on the result line
    await dlg.locator('#connDetail').evaluate((e) => { e.scrollTop += 160; }); // park high enough that the card has room below
    await cache.nth(0).hover();
    await expect(tip).toBeVisible();
    await expect(tip).not.toHaveClass(/up/);
    const row0 = (await dlg.locator('.cf-model').nth(0).boundingBox())!;
    const below = (await tip.boundingBox())!;
    expect(below.y).toBeGreaterThan(row0.y + row0.height);
    await expect(tip.locator('b').first()).toHaveText('chat-1: ok');
    await expect(tip.locator('i')).toHaveText('Usage reported by the gateway');
    await expect(tip.locator('.cf-tln')).toHaveCount(2);
    await expect(tip.locator('.cf-tln b').nth(0)).toHaveText('5');
    await expect(tip.locator('.cf-tln b').nth(1)).toHaveText('2');
    expect(await dlg.locator('.cf-mres').first().getAttribute('title')).toBeNull(); // the painted card replaced the native tooltip
    await tipAudit(tip, { fam: 'cf-tip', bg: '--raised', fg: '--text', pad: '8px 12px', z: 6, pos: 'absolute' });
    await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(dir!, 'tooltips-conn-hover-2.png'), clip: clip2(row0, below) });
    taken.push('tooltips-conn-hover-2');
    // the keyboard tier: focus alone opens the same card, blur closes it
    await dlg.locator('.dlg-title').hover(); // the pointer leaves the cell: the card closes
    await expect(tip).toHaveCount(0);
    await cache.nth(0).evaluate((e) => e.focus());
    await expect(tip).toBeVisible();
    await cache.nth(0).evaluate((e) => e.blur());
    await expect(tip).toHaveCount(0);
    // the flip: the last row parked at the form's bottom edge has no room below, the card opens above
    const last = dlg.locator('.cf-model').last();
    await dlg.locator('#connDetail').evaluate((e) => {
      const row = e.querySelector('.cf-model:last-child');
      e.scrollTop += row!.getBoundingClientRect().bottom - e.getBoundingClientRect().bottom + 2;
    });
    await last.getByLabel('Cache read price, USD per million tokens').dispatchEvent('pointerenter'); // a hover() would scroll the row back into the middle
    await expect(tip).toBeVisible();
    await expect(tip).toHaveClass(/up/);
    const up = (await tip.boundingBox())!, row2 = (await last.boundingBox())!;
    expect(up.y + up.height).toBeLessThanOrEqual(row2.y + 1);
    await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(dir!, 'tooltips-conn-flip-3.png'), clip: clip2(row2, up) });
    taken.push('tooltips-conn-flip-3');
    // no close here: the form is dirty after TEST CONNECTION, an Esc opens the unsaved-changes ask
    // instead, and the next test starts from its own page anyway
  } finally { gw.close(); }
});

// The sparkline tip (metrics.css .sp-tip with its .sp-guide): the nearest point's value and time over
// the hovered plot. The hover is the state, the shot holds it. The FIRST row is the hovered one: the
// tip paints above its plot and the panel body is a scroll container, so .sp-tip is fixed on the body
// like .pn-tip (z-index 6) to escape the body's scroll clip; the guard proves the whole bubble sits
// above the hovered plot, and the fixed position (the tipAudit pin) is what escapes the clip, the old
// absolute tip was half-clipped by it. The clip unions the whole Metrics section (header included)
// with the open tip, and the containment loop keeps every box whole inside it. The tile's own native
// title (the label, the value and the collector's hint) is pinned on the same row: the OS renders it,
// a png cannot show it.
test('tooltips-metrics-spark-4: the first-row sparkline value tip with its guide line', async ({ page }) => {
  test.setTimeout(120_000);
  const src = fakeMetricCollector();
  src.set([{ id: 'q', label: 'Queued jobs', value: 5 }, { id: 'h', label: 'Hit rate', value: 72, unit: '%' }]);
  await page.setViewportSize({ width: 1400, height: 900 });
  await metricsWorkspace(page, src);
  const card = metricCard(page, src.name);
  const first = card.locator('.mt', { hasText: 'Queued jobs' });
  await expect(first).toBeVisible({ timeout: 15_000 });
  await expect(first.getAttribute('title')).resolves.toContain('Queued jobs: 5'); // the native hint carries label and value whole
  const sp = first.locator('.sp');
  await expect(sp.locator('svg')).toHaveCount(1, { timeout: 15_000 }); // two polls make the history
  await sp.hover();
  const tip = page.locator('.sp-tip'); // fixed on the body since the escape, so scoped to the page, not the plot
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(/^\d+(\.\d+)?( .+)? at \d\d:\d\d$/); // the value, its unit, the point's time
  await expect(sp.locator('.sp-guide')).toBeVisible();
  await tipAudit(tip, { fam: 'sp-tip', bg: '--tip-bg', fg: '--tip-ink', pad: '4px 10px', z: 6, pos: 'fixed' }); // the same escape as .pn-tip
  await expect(tip).toHaveCSS('font-size', '14px'); // both light bubbles ride --fs-caption, the unify of the old 15px/14px pair
  const guide = sp.locator('.sp-guide');
  await expect(guide).toHaveCSS('width', '1px');
  await expect(guide).toHaveCSS('background-color', await tok(page, '--cyan'));
  await expect(guide).toHaveCSS('pointer-events', 'none');
  await expect(tip).toHaveCSS('white-space', 'nowrap');
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  // the panel's periodic redraw removes every .sp-tip from the body (metrics.js render) and the
  // parked pointer never re-fires pointermove over the rebuilt plot: leave the plot and come back,
  // and keep reading until the tip box lands (the popovers retry-loop pattern)
  let tbox: { x: number; y: number; width: number; height: number } | null = null;
  await expect.poll(async () => {
    if (!(await tip.isVisible().catch(() => false))) { await page.mouse.move(1, 1); await sp.hover().catch(() => {}); return false; }
    tbox = await tip.boundingBox().catch(() => null);
    return !!tbox;
  }).toBe(true);
  // the placement guard: the tip sits whole above the hovered plot, and its fixed position (the
  // tipAudit pin) is what escapes the panel body's scroll clip, wherever the row sits inside it - the
  // old absolute tip was cut in half by that clip
  const plotTop = (await sp.boundingBox())!.y;
  expect(tbox!.y + tbox!.height, 'the tip must sit whole above the hovered plot').toBeLessThan(plotTop);
  expect(tbox!.y, 'the tip runs off the viewport top').toBeGreaterThanOrEqual(0);
  // the clip holds the whole Metrics section (its header included) and the whole open tip
  const sectionBox = (await metricsBlock(page).boundingBox())!;
  const clip = clip2(sectionBox, tbox!);
  for (const [name, box] of [['section', sectionBox], ['tip', tbox!]] as [string, { x: number; y: number; width: number; height: number }][]) {
    expect(box.y, `${name} cut at the clip top`).toBeGreaterThanOrEqual(clip.y);
    expect(box.y + box.height, `${name} cut at the clip bottom`).toBeLessThanOrEqual(clip.y + clip.height);
    expect(box.x, `${name} cut at the clip left`).toBeGreaterThanOrEqual(clip.x);
    expect(box.x + box.width, `${name} cut at the clip right`).toBeLessThanOrEqual(clip.x + clip.width);
  }
  await page.screenshot({ path: join(dir!, 'tooltips-metrics-spark-4.png'), clip });
  taken.push('tooltips-metrics-spark-4');
  // the fixed tip does not scroll with the plot: a wheel on the panel body drops it (the box may not
  // overflow in this scene, so the scroll event is dispatched on the body itself, same listener)
  await metricsBlock(page).locator('.pn-body').evaluate((e) => e.dispatchEvent(new Event('scroll')));
  await expect(tip).toHaveCount(0);
  await expect(sp.locator('.sp-guide')).toHaveCount(0);
  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0); // the pointer left: the tip stays gone
});

// The jobs row start stamp (jobs.css .jr-tip): the painted tip under the hovered Time cell's right
// end, the house tip font of .pn-tip, never the native title (the OS bubble sat under the cursor and
// covered the rows below). Fixed on the body like .pn-tip, so it escapes the panel body's scroll
// clip; the tip opens only over the row's Time cell, the pointer rests there, clear of the card.
test('tooltips-jobs-row-5: the start stamp under the hovered jobs row', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = await jobsWorkspace(page);
  p.set('t1', { state: 'running', label: 'Release build', step: 'build', startedAt: new Date(Date.now() - 44 * 60_000).toISOString() });
  await watchRunners(page, p.ws, p.name, ['t1']);
  const row = jobsBlock(page).locator('li.jr');
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  await expect(row.first()).not.toHaveAttribute('title', /.*/); // the painted card replaced the native tooltip
  await row.locator('.lab').hover(); // the Job column: no tip there
  await expect(page.locator('.jr-tip')).toHaveCount(0);
  const dur = row.locator('.dur');
  await dur.hover();
  const tip = page.locator('.jr-tip');
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(/^started /);
  const db = (await dur.boundingBox())!, tb = (await tip.boundingBox())!;
  expect(tb.y).toBeGreaterThanOrEqual(db.y + db.height + 3); // below the cell, never under the pointer
  expect(tb.x + tb.width).toBeLessThanOrEqual(db.x + db.width + 1); // under the Time cell's right end
  await tipAudit(tip, { fam: 'jr-tip', bg: '--tip-bg', fg: '--tip-ink', pad: '4px 10px', z: 6, pos: 'fixed' });
  await expect(tip).toHaveCSS('font-size', '14px'); // the shared tip size, --fs-caption
  await expect(tip).toHaveCSS('font-family', /Rajdhani/); // the house UI family of .pn-tip
  await expect(tip).toHaveCSS('font-weight', '600'); // the house tip weight
  await shot(page, 'tooltips-jobs-row-5');
  await page.mouse.move(1, 1);
  await expect(tip).toHaveCount(0); // the pointer left the row: the tip closes
  // a row removed under the parked pointer (clear_runners) takes its open card with it: no stale
  // .jr-tip stays fixed on the body
  await dur.hover();
  await expect(tip).toBeVisible();
  await callTool(page, p.ws, 'clear_runners', { ids: ['t1'] });
  await expect(row).toHaveCount(0, { timeout: 15_000 });
  await expect(tip).toHaveCount(0); // the card went with its row, the pointer never moved
});

// The rule sweep: the tooltip selector families of blocks.css, connections.css, menu.css,
// metrics.css and jobs.css carry no raw hex colour, and no padding/margin/gap/width/height bypasses
// the geometry tokens role by role (a raw 14px padding or margin where var(--pad) exists, a raw 8px
// gap where var(--gap) exists, a raw 24px/30px width or height where var(--ctl-min)/var(--btn-h)
// exist).
test('the tooltip rules carry no raw hex colours and no raw geometry a token already holds', async ({ page }) => {
  const FAMS = /(^|[\s,>~])(\.pn-tip|\.sp-tip|\.sp-guide|\.cf-tip|\.cf-tln|\.jr-tip)([\s,:\[.>-]|$)/;
  const tokensCss = await (await page.request.get('/css/tokens.css')).text();
  const tokOf = (name: string) => tokensCss.match(new RegExp(`--${name}:\\s*([0-9.]+px)`))?.[1] ?? '';
  const PAD = tokOf('pad'), GAP = tokOf('gap'), CTL = tokOf('ctl-min'), BTN = tokOf('btn-h');
  const found: string[] = [];
  for (const f of ['blocks.css', 'connections.css', 'menu.css', 'metrics.css', 'jobs.css']) {
    const css = ((await (await page.request.get(`/css/${f}`)).text())).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!FAMS.test(m[1])) continue;
      const sel = m[1].trim().split('\n').at(-1)!.trim();
      for (const h of m[2].matchAll(/#[0-9a-fA-F]{3,8}\b/g)) found.push(`${f}: ${sel} carries the raw hex ${h[0]}`);
      for (const d of m[2].matchAll(/^\s*(padding|margin|gap|width|height)\s*:\s*([^;]+);/gm)) {
        const px = [...d[2].matchAll(/\b(\d+(?:\.\d+)?)px\b/g)].map((x) => x[1]);
        const bad = d[1] === 'gap' ? px.filter((v) => v === GAP.slice(0, -2))
          : /padding|margin/.test(d[1]) ? px.filter((v) => v === PAD.slice(0, -2))
          : px.filter((v) => v === CTL.slice(0, -2) || v === BTN.slice(0, -2));
        for (const v of bad) found.push(`${f}: ${sel} writes ${v}px ${d[1]} where a geometry token already holds it`);
      }
    }
  }
  expect(found).toEqual([]);
});

// The report: the audit found no offence, every gallery png exists and is non-trivially sized, and the
// corpus map lands in manifest-tooltips.json and tooltips-report.json.
const SHOTS = ['tooltips-panels-drag-1', 'tooltips-conn-hover-2', 'tooltips-conn-flip-3', 'tooltips-metrics-spark-4', 'tooltips-jobs-row-5'];
const CORPUS = [
  { surface: '.pn-tip', css: 'public/css/blocks.css', js: 'public/js/panels/body.js', trigger: 'pointer drag on the zone divider', paint: 'the light bubble, --tip-bg/--tip-ink', shot: 'tooltips-panels-drag-1' },
  { surface: '.cf-tip', css: 'public/css/connections.css', js: 'public/js/connections.js', trigger: 'hover or focus on the cache-read cell, .up flips above the last row', paint: 'the popover card, --raised/--line', shot: 'tooltips-conn-hover-2, tooltips-conn-flip-3' },
  { surface: '.sp-tip + .sp-guide', css: 'public/css/metrics.css', js: 'public/js/panels/metrics.js', trigger: 'pointer move over the sparkline', paint: 'the light bubble, --tip-bg/--tip-ink', shot: 'tooltips-metrics-spark-4' },
  { surface: '.jr-tip', css: 'public/css/jobs.css', js: 'public/js/panels/jobrows.js', trigger: 'hover on a jobs row Time cell, below its right end', paint: 'the light bubble, --tip-bg/--tip-ink, the house tip font', shot: 'tooltips-jobs-row-5' },
  { surface: 'native title attributes', css: '', js: 'panels/body.js, panels/metrics.js, tabs.js', trigger: 'OS-rendered, not shootable: pinned as DOM invariants (the grip title, the fold-toggle summary, the metric tile title, the workspace tab title)', paint: 'the browser chrome', shot: 'none' },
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
  writeFileSync(join(dir, 'manifest-tooltips.json'), `${JSON.stringify(map, null, 2)}\n`);
  writeFileSync(join(dir, 'tooltips-report.json'), `${JSON.stringify({ shots: SHOTS, corpus: CORPUS, offenceCount: offences.length, offences }, null, 2)}\n`);
});
