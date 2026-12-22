// Screenshots of the Pipelines dialog and the escalation dialog of a RUNNING Jarvis instance
// (SHOTS_BASE_URL, e.g. http://localhost:7777), for a human to look at the refactored UX. Like the
// sibling metrics-dialog-live-shots.spec.ts this spec captures only the states the real data already
// holds, and is strictly read-only: it opens the dialog through the real openPipelines() and
// escalateItem() of public/js/pipelines-dialog.js, selects list rows, scrolls and resizes the
// viewport. The step tabs, the queue's Show all and the Done fold are clicked too, and a catalog
// row is picked: all view switches of the dialog alone. No pipeline is started, paused or resumed,
// no answer button, switch, stepper, Add next or field is ever clicked, nothing is saved. Not
// part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts pipelines-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the
// run unless every png written exists and is non-trivially sized. Standalone on purpose: importing
// e2e/helpers.ts would pull in playwright.config.ts, which strips JARVIS_* env vars and makes
// throwaway XDG dirs - all wrong for a live instance, whose env and data are the user's real ones.
// Only '@playwright/test', node builtins and './live-shots-lib' are imported.
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('pipelines');
needShotsDir();
// One running instance, one browser: the tests never race each other's dialogs.
test.describe.configure({ mode: 'serial' });

// The live data, read-only: what the states are is decided by it, not by this file. GET /api/pipelines
// is the same overview the dialog polls (the catalog and the running pipelines with their escalated
// items); GET /api/panels holds the per-pipeline data the detail pane renders.
type Esc = { item: string; step: string; question?: string; to?: string };
type Pipe = { pid: string; paused: boolean; escalateTo: string; escalated: Esc[] };
type Ov = { specs: { name: string; description?: string; error?: string; globalEnabled?: boolean }[]; pipelines: Pipe[] };
const ovOf = (page: Page, ws: string) => getJson(page, `/api/pipelines?ws=${encodeURIComponent(ws)}`) as Promise<Ov>;
const wssOf = (page: Page) => getJson(page, '/api/workspaces') as Promise<{ workspaces: { id: string; name: string }[] }>;
const panelOf = async (page: Page, ws: string, pid: string) =>
  (await getJson(page, `/api/panels?ws=${encodeURIComponent(ws)}`)).find((p: any) => p.panelId === `pipeline:${pid}`)?.data as any;

const dlg = (page: Page) => page.locator('#pipelinesDlg');
const rail = (page: Page) => dlg(page).locator('.md-list');
const detail = (page: Page) => dlg(page).locator('.md-detail');

// The real openers, reached through a dynamic import of the app module the page already holds: the
// same exported functions the pipeline panel head, the queue line and the panel DECIDE button call.
// openPipelines/escalateItem live on the module's ui object, not on window (testhooks exports neither).
// The module path goes through an argument so tsc does not try to resolve the browser-side URL.
const openDlgAt = (page: Page, pid?: string) => page.evaluate((x) => import(x.mod).then((m) => m.openPipelines(x.pid)), { mod: '/js/pipelines-dialog.js', pid: pid ?? null });
const openEsc = (page: Page, pid: string, item: string) => page.evaluate((x) => import(x.mod).then((m) => m.escalateItem(x.pid, x.item)), { mod: '/js/pipelines-dialog.js', pid, item });

// A state the live data does not hold is named in the log, so the report can list what was skipped.
const miss = (state: string, why: string) => console.log(`${state}: skipped, ${why}`);
// The who-decides line of an escalated item (C13), the exact words of public/js/pipelines-dialog.js.
const WHO: Record<string, string> = { user: 'Waiting for you', both: 'Waiting for you or Jarvis (first answer wins)', arbiter: 'Waiting for Jarvis (arbiter)' };
const ANSWERS = ['Retry', 'Skip', 'Move to a step', 'Mark done', 'Rerun'];

// ---- the dialog of a running pipeline: the rail with its row selected, the detail pane, and every
// section state (queue, finished group, a paused pipeline, escalated items) the real data holds.
test('the Pipelines dialog of a running pipeline', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  let pick: { ws: { id: string; name: string }; ov: Ov; p: Pipe } | undefined;
  for (const w of (await wssOf(page)).workspaces) {
    const ov = await ovOf(page, w.id);
    const p = ov.pipelines.find((x) => !x.paused) ?? ov.pipelines[0]; // a running row holds the dialog state best
    if (p) { pick = { ws: w, ov, p }; break; }
  }
  test.skip(!pick, 'no workspace runs a pipeline: the real data holds no Pipelines dialog state');
  const { ws, ov, p } = pick!;
  const w = await openLive(page, ws.id);
  await openDlgAt(page, p.pid);
  await expect(dlg(page)).toHaveClass('dlg wide');
  await expect(dlg(page).locator('#plSub')).toHaveText(`Workspace ${w.name}`);
  const row = rail(page).locator('.md-row.sel');
  await expect(row).toContainText(p.pid);
  await expect(row.locator('.chip').first()).toHaveText(/^(Running|Paused)$/);
  await bk.shoot(page, 'pipelines-dialog', dlg(page));
  // the detail pane: the pid, the state chip, the pool line, the step tabs over the table list
  const d = await panelOf(page, ws.id, p.pid);
  test.skip(!d, 'the panel data of the pipeline is not served: the detail pane cannot render');
  await expect(detail(page).locator('.pl-head h4')).toHaveText(p.pid);
  await expect(detail(page).locator('.pl-head .chip')).toHaveText(/^(Running|Paused)$/);
  // the pool row: the label names the mode only, the stepper beside it is the single number carrier
  await expect(detail(page).locator('.pl-pool-t')).toHaveText(/^Pool: (auto|manual)$/);
  await expect(detail(page).locator('.pl-pool .pn-step-n')).toHaveText(String(d.pool));
  await bk.shoot(page, 'pipelines-pool-row', detail(page)); // the detail pane: the pool row sits under the head
  // the steps as real tabs: "All (N)" plus one tab per flow step, the counts of the rows they hold
  const tabs = detail(page).locator('.pl-tab');
  await expect(tabs).toHaveCount((d.flow?.length ?? 0) + 1);
  await expect(tabs.first()).toContainText(/^All \(\d+\)/);
  await expect(detail(page).locator('.pl-thead')).toHaveText('ItemStepTitleTime');
  expect(await detail(page).locator('.pl-thead').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
  // the detail pane alone: the whole-dialog view is the pipelines-dialog shot above
  await bk.shoot(page, 'pipelines-detail', detail(page));
  // a step tab with rows, clicked only as a view switch: the filter narrows the list, clear restores
  const busy = (d.flow ?? []).filter((s: any) => s.at > 0);
  if (busy.length) {
    await tabs.filter({ hasText: busy[0].name }).first().click();
    await expect(detail(page).locator('.pl-filter')).toContainText(`in step ${busy[0].name}`);
    await bk.shoot(page, 'pipelines-tab-filter', dlg(page));
    await detail(page).locator('.pl-clear').click();
    await expect(detail(page).locator('.pl-filter')).toHaveCount(0);
  } else miss('pipelines-tab-filter', 'no step of the pipeline holds items');
  // the queue section of the same list, with its head rows; Show all unfolds every row (a view
  // switch: the folded state comes back with the next poll)
  if (d.queued > 0) {
    await expect(detail(page).locator('.pl-sec-t').last()).toHaveText(`Queued ${d.queued}`);
    await expect(detail(page).locator('.pl-trow.q').first()).toBeVisible();
    // a queued row keeps the base .pl-trow box, no margin of its own: the composer's ask-box margin
    // rule is scoped to the ask card and never reaches the dialog, so the queue sits flush with the
    // table rhythm
    expect(await detail(page).locator('.pl-trow.q').first().evaluate((el) => `${getComputedStyle(el).marginTop} ${getComputedStyle(el).marginBottom}`)).toBe('0px 0px');
    await bk.shoot(page, 'pipelines-queue', dlg(page));
    const show = dlg(page).getByRole('button', { name: /Show the whole queue|Fold the queue/ });
    if (await show.count()) {
      await show.click();
      await expect(detail(page).locator('.pl-trow.q').first()).toBeVisible();
      // the dialog caps at 860 px, which seats only six queue rows: this one shot alone lifts the
      // cap (a view change like a resize, undone right after). A queue bigger than the lift (the
      // live data holds hundreds) scrolls inside the list box, so the check is data-tolerant:
      // every row exists, none paints outside the box, and scrolling reaches the last row.
      await page.setViewportSize({ width: 1400, height: 1400 });
      const lift = await page.addStyleTag({ content: '#pipelinesDlg { height: 1280px; }' });
      await detail(page).locator('.pl-trow.q').last().evaluate((el) => el.scrollIntoView({ block: 'end' }));
      // the in-line rows of the serial step also carry .q, so the count scopes to the Queued section
      const inside = await dlg(page).evaluate((el, want) => {
        const scroll = el.querySelector('.pl-scroll')!;
        const box = scroll.getBoundingClientRect();
        const secs = [...el.querySelectorAll('.pl-sec-t')];
        const qsec = secs.find((s) => /^Queued \d+$/.test(s.textContent ?? ''));
        if (!qsec) return `no Queued section: ${secs.map((s) => s.textContent).join(' | ')}`;
        const rows: HTMLElement[] = [];
        for (let n = (qsec.parentElement ?? qsec).nextElementSibling; n?.classList.contains('pl-trow'); n = n.nextElementSibling) rows.push(n as HTMLElement);
        if (rows.length !== want) return `Queued section holds ${rows.length} rows, the panel data says ${want}`;
        for (const r of rows) {
          const x = r.getBoundingClientRect();
          if (x.height <= 0) return 'a queued row has no height';
          if (x.left < box.left - 0.5 || x.right > box.right + 0.5) return 'a queued row paints outside the list box width';
        }
        const dlgR = el.getBoundingClientRect(), last = rows[rows.length - 1].getBoundingClientRect();
        if (box.bottom > dlgR.bottom + 0.5) return 'the list box leaks past the dialog';
        if (!(last.height > 0 && last.top >= box.top - 0.5 && last.bottom <= box.bottom + 0.5)) return 'the last queued row is not reachable by scrolling the list box';
        return '';
      }, d.queued);
      expect(inside, 'the queue scrolls inside its list box: every row exists, none painted outside, the last reachable').toBe('');
      await bk.shoot(page, 'pipelines-queue-expanded', dlg(page));
      await lift.evaluate((el) => el.parentNode?.removeChild(el)); // undo the lift: the later shots keep the real 860 px cap
      await page.setViewportSize({ width: 1400, height: 1000 });
      await dlg(page).getByRole('button', { name: /Fold the queue|Show the whole queue/ }).click(); // fold back: a view switch only
    } else miss('pipelines-queue-expanded', 'the whole queue fits the head rows');
  } else miss('pipelines-queue', 'the pipeline holds no queued items');
  // the Done group, only when items finished: unfolded before the shot (a view switch), so the
  // finished rows are in the picture, not only the folded head line
  if (d.finishedCount > 0) {
    const fin = detail(page).locator('.pl-fin');
    await expect(fin).toBeVisible();
    await expect(fin).toHaveText(/Done: \d+/);
    await fin.click();
    await expect(detail(page).locator('.pl-fin')).toHaveAttribute('aria-expanded', 'true');
    const finlist = detail(page).locator('.pl-finlist');
    await expect(finlist).toBeVisible();
    await expect(finlist).toContainText(/\S/);
    await bk.shoot(page, 'pipelines-done', dlg(page));
  } else miss('pipelines-done', 'no item of the pipeline has finished');
  // the auto-selected open (Q41 A): reopened without a pid, the dialog picks a running pipeline (the
  // one with items in flight, else the first one) on its own, never a blank pane
  await page.keyboard.press('Escape');
  await expect(dlg(page)).not.toBeVisible();
  await openDlgAt(page);
  await expect(dlg(page)).toBeVisible();
  await expect(rail(page).locator('.md-row.sel')).toContainText(new RegExp(ov.pipelines.map((x) => x.pid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')));
  await expect(detail(page).locator('.pl-head h4, .md-detail h4')).toBeVisible();
  await bk.shoot(page, 'pipelines-autoselect', dlg(page));
  const selRow = rail(page).locator('.md-row.sel');
  if (!(await selRow.locator('.chip').count())) await rail(page).locator(`.md-row[data-name="${p.pid}"]`).filter({ has: page.locator('.chip') }).click(); // a spec row got picked: back to the pipeline (the spec of the same name also carries the data-name)
  // a paused pipeline of the same workspace: the full pause reason, the Pause/Resume button never clicked
  const paused = p.paused ? p : ov.pipelines.find((x) => x.paused && x.pid !== p.pid);
  let sel = p.pid;
  if (paused) {
    if (paused.pid !== sel) { await rail(page).locator(`.md-row[data-name="${paused.pid}"]`).filter({ has: page.locator('.chip') }).click(); sel = paused.pid; } // row selection only (the spec of the same name also carries the data-name)
    await expect(detail(page).locator('.pl-note')).toHaveText(/^Paused (by|at|after)/);
    const b = detail(page).locator('.pl-head .btn');
    await expect(b).toBeVisible();
    await expect(b).toHaveText(/^(Pause|Resume)$/);
    await bk.shoot(page, 'pipelines-paused', dlg(page));
  } else miss('pipelines-paused', 'no pipeline of this workspace is paused');
  // escalated items: the Needs you section, the reason, the who-decides line, the answers never clicked
  const escP = ov.pipelines.find((x) => x.escalated.length);
  if (escP) {
    if (escP.pid !== sel) { await rail(page).locator(`.md-row[data-name="${escP.pid}"]`).filter({ has: page.locator('.chip') }).click(); } // row selection only
    const d2 = await panelOf(page, ws.id, escP.pid);
    const item = d2?.items?.find((i: any) => i.state === 'escalated');
    const route = (item?.escTo ?? d2?.escalateTo ?? escP.escalateTo) as string;
    await expect(detail(page).locator('.pl-lbl', { hasText: 'Needs you' })).toBeVisible();
    const box = detail(page).locator('.esc-item', { hasText: item?.id ?? escP.escalated[0].item });
    await expect(box.locator('.esc-who')).toHaveText(WHO[route] ?? /Waiting for/);
    if (route !== 'arbiter') await expect(box.locator('.ans .btn')).toHaveText(ANSWERS); // visible, never clicked
    else await expect(box.locator('.ans')).toHaveCount(0); // the arbiter answers: read-only
    // the block itself: the whole-dialog view of this state is the pipelines-autoselect shot above
    await bk.shoot(page, 'pipelines-needs-you', box);
  } else miss('pipelines-needs-you', 'no pipeline of this workspace holds escalated items');
});

// ---- the catalog: the "Start a pipeline" section, an invalid spec, a spec under "Disabled
// everywhere"; the START buttons and the switch are only ever looked at.
test('the spec catalog of the dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  let pick: { ws: { id: string; name: string }; ov: Ov } | undefined;
  for (const w of (await wssOf(page)).workspaces) {
    const ov = await ovOf(page, w.id);
    if (ov.specs.length) { pick = { ws: w, ov }; break; }
  }
  test.skip(!pick, 'no workspace holds pipeline specs: the real data holds no catalog state');
  const w = await openLive(page, pick!.ws.id);
  await openDlgAt(page);
  await expect(dlg(page).locator('#plSub')).toHaveText(`Workspace ${w.name}`);
  await expect(rail(page).locator('.md-cap', { hasText: 'Start a pipeline' })).toBeVisible();
  const s = pick!.ov.specs.find((x) => !x.error && x.globalEnabled !== false) ?? pick!.ov.specs[0];
  const row = rail(page).locator(`.md-row[data-name="${s.name}"]`).filter({ hasNot: page.locator('.chip') }); // a running pipeline of the spec shares the data-name
  await expect(row).toBeVisible();
  await expect(row.getByRole('button', { name: `Start pipeline ${s.name}` })).toBeVisible(); // never clicked
  // the catalog itself in the shot, not a copy of the running pipeline's detail: the spec row is
  // selected (row selection only) and the rail scrolls the Start a pipeline section into view
  await row.click();
  await expect(detail(page).locator('.pl-head h4')).toHaveText(s.name);
  await row.scrollIntoViewIfNeeded();
  await expect(rail(page).locator('.md-cap', { hasText: 'Start a pipeline' })).toBeVisible();
  await bk.shoot(page, 'pipelines-catalog', dlg(page));
  // an invalid spec: the Invalid chip, the one-line reason (the file name only, never the full path)
  const bad = pick!.ov.specs.find((x) => x.error);
  if (bad) {
    const brow = rail(page).locator(`.md-row[data-name="${bad.name}"]`).filter({ hasNot: page.locator('.chip', { hasText: /^(Running|Paused)$/ }) }); // a running pipeline of the spec shares the data-name; the Invalid chip of the spec row itself must not exclude it
    await expect(brow.locator('.chip', { hasText: 'Invalid' })).toBeVisible();
    await expect(brow.locator('.md-sub')).toContainText(/\S/);
    await bk.shoot(page, 'pipelines-invalid', dlg(page));
  } else miss('pipelines-invalid', 'no invalid spec in the catalog');
  // a spec under the "Disabled everywhere" sublist: the switch in its detail, never toggled
  const off = pick!.ov.specs.find((x) => x.globalEnabled === false);
  if (off) {
    await expect(rail(page).locator('.md-cap', { hasText: 'Disabled everywhere' })).toBeVisible();
    await rail(page).locator(`.md-row[data-name="${off.name}"]`).filter({ hasNot: page.locator('.chip') }).click(); // row selection only
    const sw = detail(page).locator('[role=switch]');
    await expect(sw).toBeVisible();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
    await bk.shoot(page, 'pipelines-disabled-everywhere', dlg(page));
  } else miss('pipelines-disabled-everywhere', 'no spec is disabled everywhere');
});

// ---- the 900x700 viewport: the master-detail collapses, the list becomes the strip above the detail.
test('the narrow strip of the dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  // any workspace that puts content in the dialog: a running pipeline, else the catalog
  let ws: { id: string; name: string } | undefined, pid: string | undefined;
  for (const w of (await wssOf(page)).workspaces) {
    const ov = await ovOf(page, w.id);
    if (ov.pipelines.length) { ws = w; pid = ov.pipelines[0].pid; break; }
    if (!ws && ov.specs.length) ws = w;
  }
  test.skip(!ws, 'no pipeline and no spec anywhere: the dialog would hold no content');
  await openLive(page, ws!.id);
  await openDlgAt(page, pid);
  await expect(dlg(page)).toBeVisible();
  await page.setViewportSize({ width: 900, height: 700 });
  const list = await rail(page).boundingBox();
  const det = await detail(page).boundingBox();
  expect(list, 'the list box').not.toBeNull();
  expect(det, 'the detail box').not.toBeNull();
  expect(list!.y, 'the strip sits above the detail').toBeLessThan(det!.y);
  // the pane scrolls as a whole at this width: park the Done group at the bottom so the item
  // list, the queue and the finished group are what the shot shows, not the pane's top
  const fin = detail(page).locator('.pl-fin');
  if (await fin.count()) await fin.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  else await detail(page).locator('.pl-scroll').evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await bk.shoot(page, 'pipelines-900', dlg(page));
});

// ---- the escalation dialog of one item, only when a workspace holds an escalated item a USER can
// decide (escalate.to user or both): an arbiter-routed one has no buttons, and the state cannot be
// manufactured read-only. Opened through the same escalateItem() the panel DECIDE button calls;
// closed with Escape only, never with an answer.
test('the escalation dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  let hit: { ws: { id: string; name: string }; p: Pipe; e: Esc; route: string } | undefined;
  outer: for (const w of (await wssOf(page)).workspaces) {
    const ov = await ovOf(page, w.id);
    for (const p of ov.pipelines) for (const e of p.escalated) {
      const route = (e.to ?? p.escalateTo) as string;
      if (route !== 'arbiter') { hit = { ws: w, p, e, route }; break outer; }
    }
  }
  test.skip(!hit, 'no workspace holds an escalated item a user can decide: the state cannot be manufactured read-only');
  const { ws, p, e, route } = hit!;
  await openLive(page, ws.id);
  await openEsc(page, p.pid, e.item);
  const box = page.locator('#escalateDlg');
  await expect(box).toBeVisible();
  await expect(page.locator('#escTitle')).toHaveText(`${e.item} needs you`);
  await expect(page.locator('#escSub')).toHaveText(`pipeline ${p.pid}, step ${e.step}`);
  await expect(box.locator('.esc-why')).toContainText(/\S/);
  await expect(box.locator('.esc-who')).toHaveText(WHO[route]);
  await expect(box.locator('.ans .btn')).toHaveText(ANSWERS); // visible, never clicked
  await bk.shoot(page, 'escalate-dialog', box);
  await page.keyboard.press('Escape'); // the only close this spec ever does
  await expect(box).not.toBeVisible();
});

// The self-check: every png written exists and is non-trivially sized; the mapping lands in manifest-live.json.
test.afterAll(() => bk.done());
