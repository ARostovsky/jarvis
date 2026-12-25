// Screenshots of every visual state of the archive area: the gear menu with zero archived
// workspaces, the Archived workspaces dialog (project groups collapsed and expanded, the
// no-project-folder head, a scrolling group, search match and no match, the DELETE info
// breakdown) and the New workspace dialog (the open and the filtered project combobox, the
// notes prefill hint), plus the danger-framed #choice of a dirty agent delete. Not part of
// `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4752 npm run shots:archive
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails
// the run unless every png exists and is non-trivially sized.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, say, events, openArchive, uniq, tmp, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4752 npm run shots:archive');
// The whole file shares one server, so its tests run one after another and every test deletes
// the workspaces it archived (the shared-server pattern of scripts/shots/metrics-dialog-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing
test.use({ viewport: { width: 1400, height: 1000 } });

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a
// half-rendered frame (the shot() of scripts/shots/ux-shots.spec.ts).
const shot = async (page: Page, name: string, loc: Locator) => {
  await page.mouse.move(1, 1); // park the mouse: no hovered row or button in the shot
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await loc.screenshot({ path: join(dir!, `${name}.png`) });
};

// One live workspace that stays for the whole run: with it the page never falls to the empty
// screen when a test archives the workspace it is on (refreshTabs switches to it instead).
let anchor = '';
const booted = async (page: Page) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
};

// Every workspace a test made; wiped in afterEach (archived ones deleted, live ones archived
// first) so the next test starts from a clean archive list.
const made: { id: string; name: string; archived?: boolean }[] = [];
const archiveMade = async (page: Page) => {
  for (const w of made) {
    expect((await post(page, '/api/workspaces/archive', { ws: w.id })).ok(), w.name).toBe(true);
    w.archived = true;
  }
};
test.afterEach(async ({ page }) => {
  for (const w of made.splice(0)) {
    if (!w.archived) expect((await post(page, '/api/workspaces/archive', { ws: w.id })).ok(), w.name).toBe(true);
    expect((await post(page, '/api/workspaces/archived/delete', { id: w.id, name: w.name })).ok(), w.name).toBe(true);
  }
  await page.keyboard.press('Escape'); // close a dialog or menu a failed test left open
});

const dlg = (page: Page) => page.locator('#archived');
const rows = (page: Page) => dlg(page).locator('#archivedList .ari');
// The gear item is enabled only once the page's 2 s poll saw the archive: retry the whole open.
const openArchivedDlg = async (page: Page, n: number) => {
  await expect.poll(async () => (await (await page.request.get('/api/workspaces')).json()).archived.length).toBe(n);
  for (let i = 0; i < 3; i++) {
    await openArchive(page);
    try { return void (await expect(dlg(page)).toBeVisible({ timeout: 5000 })); } catch { await page.waitForTimeout(500); }
  }
  throw new Error('the Archived workspaces dialog did not open (its gear item was still disabled)');
};

// Spawns one agent that runs `task` on the fake SDK and waits until it and Jarvis (its report
// turn) are idle (the helper of e2e/server/ignored-files.spec.ts).
async function spawnIdle(page: Page, ws: string, name: string, task: string) {
  expect((await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`)).ok()).toBe(true);
  await expect(page.locator('#nodes .node', { hasText: name })).toHaveClass(/\bidle\b/);
  await expect.poll(() => events(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length).toBe(2);
  return events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)!.agent;
}
async function askDelete(page: Page, name: string) {
  await page.locator('#nodes .node', { hasText: name }).press('Enter'); // the graph keeps moving, so no click
  await page.click('#pdelete'); // DELETE asks twice: the first click only arms it
  await page.waitForTimeout(400);
  await page.click('#pdelete');
  await expect(page.locator('#choice')).toBeVisible();
}

// archive-menu-disabled.png: the gear menu with zero archived workspaces, its Archived
// workspaces item disabled with the hint repeated as a muted second line.
test('archive-menu-disabled.png: the gear menu with zero archived workspaces', async ({ page }) => {
  test.setTimeout(120_000);
  // order-independence: another spec on the shared server may have left archived workspaces behind;
  // delete every one of them and wait until the list is empty before asserting the disabled item.
  await expect.poll(async () => {
    const arch = (await (await page.request.get('/api/workspaces')).json()).archived as { id: string; name: string }[];
    for (const w of arch) await post(page, '/api/workspaces/archived/delete', { id: w.id, name: w.name });
    return (await (await page.request.get('/api/workspaces')).json()).archived.length;
  }, { timeout: 15_000 }).toBe(0);
  const name = uniq('anchor');
  anchor = await createWs(page, name); // the live workspace every later test falls back to
  await open(page, name);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const item = page.getByRole('menuitem', { name: 'Archived workspaces…' });
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await expect(item).toHaveAttribute('title', 'No archived workspaces');
  await expect(item.locator('.sub')).toHaveText('No archived workspaces');
  await shot(page, 'archive-menu-disabled', page.locator('#menu'));
  await page.keyboard.press('Escape');
  await expect(page.locator('#menu')).not.toHaveClass(/open/);
});

// archive-groups.png: two project groups, both collapsed at first, one expanded by a head click.
test('archive-groups.png: two project groups, collapsed heads, one expanded', async ({ page }) => {
  test.setTimeout(120_000);
  const root = tmp('archgr');
  const proj = (n: string) => { const d = join(root, n); mkdirSync(d); return d; };
  const p1 = proj('alpha'), p2 = proj('beta');
  for (const [p, names] of [[p1, ['alpha-one', 'alpha-two']], [p2, ['beta-one', 'beta-two', 'beta-three']]] as [string, string[]][])
    for (const n of names) { const nm = uniq(n); made.push({ id: await createWs(page, nm, { project: p }), name: nm }); }
  await archiveMade(page);
  await booted(page);
  await openArchivedDlg(page, 5);
  const heads = dlg(page).locator('#archivedList .agh');
  await expect(heads).toHaveCount(2);
  await expect(heads.nth(0)).toHaveAttribute('aria-expanded', 'false'); // groups start collapsed
  await expect(heads.nth(1)).toHaveAttribute('aria-expanded', 'false');
  await expect(heads.nth(0).locator('+ .agb')).toBeHidden();
  await expect(heads.nth(1).locator('+ .agb')).toBeHidden();
  const alpha = dlg(page).locator('#archivedList .agh', { hasText: 'alpha' });
  await alpha.click();
  await expect(alpha).toHaveAttribute('aria-expanded', 'true');
  await expect(alpha.locator('.agc')).toHaveText('2');
  await expect(rows(page).filter({ visible: true })).toHaveCount(2); // only the open group shows rows
  await expect(dlg(page).locator('#archivedList .agh', { hasText: 'beta' })).toHaveAttribute('aria-expanded', 'false');
  await shot(page, 'archive-groups', dlg(page));
  // the group head hovers with the one --cyan-a08 row wash of every row list (the collapsed beta head)
  const beta = dlg(page).locator('#archivedList .agh', { hasText: 'beta' });
  await beta.hover();
  {
    const wash = await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.backgroundColor = 'var(--cyan-a08)';
      document.body.append(d);
      const c = getComputedStyle(d).backgroundColor;
      d.remove();
      return c;
    });
    await expect(beta).toHaveCSS('background-color', wash);
  }
  await page.keyboard.press('Escape');
  await expect(dlg(page)).toBeHidden();
});

// archive-group-empty-project.png: a workspace without a project folder sits under the
// "no project folder" head.
test('archive-group-empty-project.png: the no-project-folder group', async ({ page }) => {
  test.setTimeout(120_000);
  const nm = uniq('noproj');
  made.push({ id: await createWs(page, nm), name: nm });
  await archiveMade(page);
  await booted(page);
  await openArchivedDlg(page, 1);
  const head = dlg(page).locator('#archivedList .agh');
  await expect(head).toHaveCount(1);
  await expect(head.locator('.agn')).toHaveText('no project folder');
  await expect(head).toHaveAttribute('title', 'no project folder'); // no path: the head keeps the name as its tooltip
  await head.click();
  await expect(rows(page).filter({ visible: true })).toHaveCount(1);
  await expect(rows(page).locator('.arn')).toHaveText(nm);
  // the RESTORE/DELETE pair sits on the 6px dialog-button rhythm, closer than the row's 12px text-column gap (user report)
  const gaps = await dlg(page).evaluate(() => {
    const r = [...document.querySelector<HTMLElement>('#archivedList .ari')!.children].map((el) => el.getBoundingClientRect());
    return { pair: Math.round(r[3].left - r[2].right), text: Math.round(r[1].left - r[0].right) };
  });
  expect(gaps.pair).toBe(6);
  expect(gaps.text).toBe(12);
  await shot(page, 'archive-group-empty-project', dlg(page));
  await page.keyboard.press('Escape');
});

// archive-many.png: one group of eighteen, the dialog's list scrolls.
test('archive-many.png: one group of eighteen, the list scrolls', async ({ page }) => {
  test.setTimeout(180_000);
  const p = tmp('archmany');
  for (let i = 0; i < 18; i++) { const nm = uniq('many'); made.push({ id: await createWs(page, nm, { project: p }), name: nm }); }
  await archiveMade(page);
  await booted(page);
  await openArchivedDlg(page, 18);
  const head = dlg(page).locator('#archivedList .agh');
  await expect(head).toHaveCount(1);
  await expect(head.locator('.agc')).toHaveText('18');
  await head.click();
  await expect(rows(page).filter({ visible: true })).toHaveCount(18);
  const s = await page.evaluate(() => { const l = document.querySelector('#archivedList') as HTMLElement; return { sh: l.scrollHeight, ch: l.clientHeight }; });
  expect(s.sh, `the list must scroll: scrollHeight ${s.sh} against clientHeight ${s.ch}`).toBeGreaterThan(s.ch);
  await shot(page, 'archive-many', dlg(page));
  await page.keyboard.press('Escape');
});

// archive-search-match.png and archive-search-nomatch.png: a query opens every matching group
// with heads that no longer toggle; a query without a match says so.
test('archive-search-match.png and archive-search-nomatch.png: search opens the matching groups, a miss says so', async ({ page }) => {
  test.setTimeout(120_000);
  const root = tmp('archsearch');
  const proj = (n: string) => { const d = join(root, n); mkdirSync(d); return d; };
  const p1 = proj('alpha'), p2 = proj('beta');
  for (const [p, n] of [[p1, 'alpha-one'], [p1, 'alpha-two'], [p2, 'beta-one'], [p2, 'beta-two']] as [string, string][]) {
    const nm = uniq(n);
    made.push({ id: await createWs(page, nm, { project: p }), name: nm });
  }
  await archiveMade(page);
  await booted(page);
  await openArchivedDlg(page, 4);
  await dlg(page).locator('#archSearch').fill('alpha');
  const heads = dlg(page).locator('#archivedList .agh');
  await expect(heads).toHaveCount(1); // only the matching group is drawn
  await expect(heads).toHaveAttribute('aria-disabled', 'true'); // a search shows every match open, so the head does not toggle
  await expect(rows(page).filter({ visible: true })).toHaveCount(2);
  await expect(dlg(page)).toHaveClass(/searching/); // the query fixes the dialog's height
  await shot(page, 'archive-search-match', dlg(page));
  await dlg(page).locator('#archSearch').fill('zzz');
  await expect(dlg(page).locator('#archivedList .are')).toHaveText('No archived workspace matches "zzz".');
  await shot(page, 'archive-search-nomatch', dlg(page));
  await page.keyboard.press('Escape');
});

// archive-delete-info.png: the DELETE of an archived workspace opens #choice with the
// multi-line breakdown of what goes for good and what is kept, in the danger frame.
test('archive-delete-info.png: the DELETE info breakdown of an archived workspace', async ({ page }) => {
  test.setTimeout(180_000);
  const nm = uniq('archdel');
  const ws = await createWs(page, nm);
  made.push({ id: ws, name: nm });
  await open(page, nm);
  const agent = await spawnIdle(page, ws, 'writer', 'write notes.txt mine\nsay done'); // a plain workdir: it parks in the archive
  await archiveMade(page);
  await booted(page);
  await openArchivedDlg(page, 1);
  await dlg(page).locator('#archivedList .agh', { hasText: 'no project folder' }).click(); // its rows start collapsed
  const row = rows(page).filter({ hasText: nm });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'DELETE' }).click();
  const choice = page.locator('#choice');
  await expect(choice).toBeVisible();
  await expect(dlg(page)).toBeHidden(); // the list closed for the ask
  await expect(page.locator('#choiceTitle')).toHaveText(`DELETE "${nm}" PERMANENTLY?`);
  const text = page.locator('#choiceText');
  await expect(text).toContainText('Deleted for good: the event log (graph, chats, board) of 1 agent(s) and Jarvis.');
  await expect(text).toContainText(`Deleted for good: plain workdirs ${agent.id}.`);
  await expect(text).toContainText('No parked ignored files to delete.');
  await expect(text).toContainText('No agent branches.');
  await expect(choice).toHaveClass(/warn/); // DELETE FOREVER is a danger choice: the amber frame
  await expect(page.locator('#choiceButtons').getByRole('button')).toHaveText(['CANCEL', 'DELETE FOREVER']); // CANCEL leads, the lone danger choice takes the confirm seat
  await shot(page, 'archive-delete-info', choice);
  await page.locator('#choiceButtons').getByRole('button', { name: 'CANCEL' }).click();
  await expect(choice).toBeHidden();
});

// archive-newws-combobox-open.png, archive-newws-combobox-filtered.png and
// archive-newws-notes-hint.png: the New workspace dialog's project combobox open over the
// recent folders, closed by a matchless filter, and the prefill hint of the notes folder.
test('archive-newws-combobox-open.png, archive-newws-combobox-filtered.png and archive-newws-notes-hint.png: the New workspace dialog combobox and the notes hint', async ({ page }) => {
  test.setTimeout(120_000);
  const root = tmp('archnew');
  const proj = (n: string) => { const d = join(root, n); mkdirSync(d); return d; };
  const alpha = proj('alpha'), beta = proj('beta'), gamma = proj('gamma');
  const notes = tmp('archnotes');
  for (const [p, extra] of [[alpha, { project: alpha, notes }], [beta, { project: beta }], [gamma, { project: gamma }]] as [string, object][]) {
    const nm = uniq('newws');
    made.push({ id: await createWs(page, nm, extra), name: nm });
  }
  await booted(page);
  await page.locator('#tabs button[title="New workspace"]').click(); // its accessible name is '+', the title carries the words
  const ndlg = page.locator('#newws');
  await expect(ndlg).toBeVisible();
  await page.getByRole('button', { name: 'Show recent project folders' }).click();
  const list = page.locator('#wsProject-list');
  await expect(list).toBeVisible();
  await expect.poll(async () => list.getByRole('option').count()).toBeGreaterThanOrEqual(3); // this run's recent project folders
  await shot(page, 'archive-newws-combobox-open', ndlg);
  await page.fill('#wsProject', 'zzz');
  await expect(list).toBeHidden(); // no match: the list closes
  await expect(page.locator('#wsProject')).toHaveAttribute('aria-expanded', 'false');
  await shot(page, 'archive-newws-combobox-filtered', ndlg);
  await page.fill('#wsProject', alpha); // a project with notes history prefills the notes folder
  await expect(page.locator('#wsNotes')).toHaveValue(notes);
  const hint = page.locator('#notesHint');
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('from previous workspace');
  await shot(page, 'archive-newws-notes-hint', ndlg);
  await ndlg.getByRole('button', { name: 'CANCEL' }).click();
  await expect(ndlg).toBeHidden();
});

// archive-choice-danger.png: the danger-framed #choice of a dirty agent delete (files outside
// git, so only discard).
test('archive-choice-danger.png: the danger frame of #choice on a dirty agent delete', async ({ page }) => {
  test.setTimeout(180_000);
  const nm = uniq('dirtyagent');
  const ws = await createWs(page, nm);
  made.push({ id: ws, name: nm });
  await open(page, nm);
  const agent = await spawnIdle(page, ws, 'keeper', 'write notes.txt mine\nsay done');
  await askDelete(page, 'keeper');
  const choice = page.locator('#choice');
  await expect(choice).toHaveClass(/warn/); // DISCARD & DELETE is a danger choice: the amber frame
  await expect(page.locator('#choiceTitle')).toHaveText('FILES OUTSIDE GIT');
  await expect(page.locator('#choiceText')).toHaveText(`${agent.id}'s workdir is not in git, its files are deleted with it:\nnotes.txt`);
  await expect(page.locator('#choiceButtons').getByRole('button')).toHaveText(['CANCEL', 'DISCARD & DELETE']); // CANCEL leads, the lone danger choice takes the confirm seat
  await shot(page, 'archive-choice-danger', choice);
  await page.locator('#choiceButtons').getByRole('button', { name: 'CANCEL' }).click();
  await expect(choice).toBeHidden();
  // clean up: discard-delete the agent, so the afterEach wipe archives an empty workspace
  expect((await post(page, '/api/delete', { ws, id: agent.id, dirty: 'discard' })).ok()).toBe(true); // the route takes ws and id
  await expect(page.locator('#nodes .node', { hasText: 'keeper' })).toHaveCount(0);
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json
// (merged with the ones of other specs that run into the same folder).
const SHOTS = [
  'archive-menu-disabled', 'archive-groups', 'archive-group-empty-project', 'archive-many',
  'archive-search-match', 'archive-search-nomatch', 'archive-delete-info',
  'archive-newws-combobox-open', 'archive-newws-combobox-filtered', 'archive-newws-notes-hint',
  'archive-choice-danger',
];
test.afterAll(() => {
  if (!dir) return;
  const mf = join(dir, 'manifest.json');
  const map: Record<string, string> = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(mf, `${JSON.stringify(map, null, 2)}\n`);
});
