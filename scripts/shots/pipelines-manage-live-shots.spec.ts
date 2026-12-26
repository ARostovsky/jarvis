// Live shots of the MANAGE tab's batch states and the two fixed visuals of the Pipelines dialog:
// the stepper hover that must span its whole clickable cell (once a 6px stray margin sat between
// the highlight and the stepper frame), the tab bars that must draw one bottom line (once the
// bar's border and the tabs' own border stacked into a double line), the staged-draft state of
// the batch (Confirm/Revert in the footer, the amber badge and the "staged, until Confirm" hint of a
// staged row) and the pool-above-max fact strip. Like the sibling pipelines-live-shots.spec.ts
// this spec runs against a RUNNING instance (SHOTS_BASE_URL) and is strictly read-only towards
// the server: the batch never sends anything until its Confirm is clicked, and this spec never
// clicks it - the staged draft is a view state the Revert (discard) button undo, so the one
// stepper click below leaves the instance exactly as it was.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts pipelines-manage-live-shots.spec.ts
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('pipelines-manage');
needShotsDir();
test.describe.configure({ mode: 'serial' });

// shortcut: the pngjs class playwright bundles for its own screenshot diffs, reached by file path
// because the package exports map hides it; if the path moves, swap in a direct pngjs dependency.
const req = createRequire(import.meta.url);
const { PNG } = req(join(dirname(req.resolve('playwright-core')), 'lib', 'utilsBundle.js')) as {
  PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } };
};
// The right-most column whose pixels differ between two shots of the same element: where the hover
// paint actually ends. Null when the shots are identical.
const diffRight = (a: Buffer, b: Buffer): number | null => {
  const A = PNG.sync.read(a), B = PNG.sync.read(b);
  if (A.width !== B.width || A.height !== B.height) throw new Error('diff of shots of different sizes');
  let right = -1;
  for (let y = 0; y < A.height; y++) for (let x = right + 1; x < A.width; x++) {
    const i = (y * A.width + x) * 4;
    if (A.data[i] !== B.data[i] || A.data[i + 1] !== B.data[i + 1] || A.data[i + 2] !== B.data[i + 2]) { if (x > right) right = x; }
  }
  return right < 0 ? null : right;
};

type Auto = { every: number; min: number; max: number; onShrink: number; onGrow: number };
type Pipe = { pid: string; defaults?: Auto; overrides?: Partial<Auto> };
const dlg = (page: Page) => page.locator('#pipelinesDlg');
const detail = (page: Page) => dlg(page).locator('.md-detail');
const openDlgAt = (page: Page, pid?: string) => page.evaluate((x) => import(x.mod).then((m) => m.openPipelines(x.pid)), { mod: '/js/pipelines-dialog.js', pid: pid ?? null });
const miss = (state: string, why: string) => console.log(`${state}: skipped, ${why}`);

test('the MANAGE batch states and the fixed visuals: the stepper hover, the tab lines, the staged draft, the pool-above-max strip', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  let pick: { ws: { id: string; name: string }; p: Pipe & { paused: boolean } } | undefined;
  for (const w of (await getJson(page, '/api/workspaces')).workspaces) {
    const ov = await getJson(page, `/api/pipelines?ws=${encodeURIComponent(w.id)}`);
    const p = (ov.pipelines ?? []).find((x: any) => !x.paused && x.defaults);
    if (p) { pick = { ws: w, p }; break; }
  }
  test.skip(!pick, 'no workspace runs a pipeline with a pool_autoscale section: the real data holds no MANAGE state');
  const { ws, p } = pick!;
  await openLive(page, ws.id);
  await openDlgAt(page, p.pid);
  await expect(dlg(page)).toBeVisible();

  // the tab bars draw ONE bottom line: the bar's own border, the inactive tabs' own border stays
  // transparent, the active tab keeps its cyan underline (the double-line regression spec)
  const vt = detail(page).locator('.pl-vtab');
  await expect(vt).toHaveText(['RUNS', 'MANAGE', 'SPEC']);
  for (const bar of await detail(page).locator('.pl-tabs').all()) {
    expect(await bar.evaluate((el) => getComputedStyle(el).borderBottomWidth), 'the bar carries the one bottom line').toBe('2px');
    expect(await bar.locator('.active').evaluate((el) => getComputedStyle(el).borderBottomColor), 'the active tab keeps the cyan underline').toBe('rgb(79, 216, 255)');
    for (const t of await bar.locator(':scope > button:not(.active)').all())
      expect(await t.evaluate((el) => getComputedStyle(el).borderBottomColor), 'an inactive tab paints no second line').toBe('rgba(0, 0, 0, 0)');
  }
  await bk.shoot(page, 'pipelines-runs-tabs', dlg(page));

  // MANAGE: the normal state first, then the stepper hover spanning the full clickable cell (the
  // raster check the old geometry specs lacked: the paint must reach the stepper frame's inner right edge)
  await vt.filter({ hasText: 'MANAGE' }).click();
  await expect(detail(page).locator('.pl-pool-t')).toHaveText(/^Pool: (auto|manual)$/);
  await bk.shoot(page, 'pipelines-manage', dlg(page));
  const stepper = detail(page).locator('.pl-mg-row[data-field="min"] .pn-step');
  const plus = stepper.locator('.pn-step-b').nth(1);
  if (await plus.isEnabled()) {
    const [sb, pb] = [await stepper.boundingBox(), await plus.boundingBox()];
    expect(Math.abs(pb!.x + pb!.width - (sb!.x + sb!.width - 1)), 'the plus cell is flush with the frame edge: no dead strip inside the frame').toBeLessThanOrEqual(0.5);
    const plain = await stepper.screenshot();
    await plus.hover();
    const hovered = await stepper.screenshot();
    const right = diffRight(plain, hovered);
    expect(right, 'the hover paints the cell').not.toBeNull();
    expect(right!, 'the highlight reaches the frame edge: no unhighlighted gap').toBeGreaterThanOrEqual(PNG.sync.read(hovered).width - 2.5);
    await bk.shoot(page, 'pipelines-manage-hover-cell', dlg(page)); // the dialog while the cell is hovered: the highlight is visible in place
    await page.mouse.move(0, 0);
  } else miss('pipelines-manage-hover-cell', 'the plus cell of the min stepper is disabled at its bound');

  // the pool-above-max fact strip, whatever the real data holds
  const strip = detail(page).locator('.pl-mg-warn');
  const panel = (await getJson(page, `/api/panels?ws=${encodeURIComponent(ws.id)}`)).find((x: any) => x.panelId === `pipeline:${p.pid}`)?.data;
  if (panel && panel.pool > (p.overrides?.max ?? p.defaults!.max)) {
    await expect(strip).toHaveText(`Pool ${panel.pool} sits above autoscale max ${p.overrides?.max ?? p.defaults!.max}`);
    await bk.shoot(page, 'pipelines-manage-poolwarn', detail(page));
  } else miss('pipelines-manage-poolwarn', 'the pool sits at or below the autoscale max');

  // the staged-draft state of the batch: one stepper click stages, nothing is sent (the batch has
  // no Confirm click here), the discard button undoes it before the spec ends
  const count = detail(page).locator('.pl-mg-count');
  const before = await count.textContent();
  if (await plus.isEnabled()) {
    await plus.click();
    await expect(detail(page).locator('.pl-mg-row[data-field="min"]')).toHaveClass(/chg/);
    const effMin = p.overrides?.min ?? p.defaults!.min;
    await expect(detail(page).locator('.pl-mg-row[data-field="min"] .pl-mg-h')).toHaveText(new RegExp(`^${effMin + 1} staged, ${effMin} until Confirm$`));
    await expect(count).toHaveText('1 field staged');
    await expect(detail(page).getByRole('button', { name: `Apply the staged values of pipeline ${p.pid}` })).toBeVisible();
    await expect(detail(page).getByRole('button', { name: `Discard the staged values of pipeline ${p.pid}` })).toBeVisible();
    await bk.shoot(page, 'pipelines-manage-staged', dlg(page));
    await detail(page).getByRole('button', { name: `Discard the staged values of pipeline ${p.pid}` }).click();
    await expect(count).toHaveText(before!);
  } else miss('pipelines-manage-staged', 'the plus cell of the min stepper is disabled at its bound');
});

test.afterAll(() => { bk.done(); });
