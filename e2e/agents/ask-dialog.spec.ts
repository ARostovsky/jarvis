// The ask dialog (Q12-C): the bookmark rail, the dock pill, the non-modal first open, the per-reqId
// answer locking. The fake's perm command drives every kind of pending item; a global memory promote
// is staged the way e2e/agents/memory.spec.ts stages it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, tab, uniq, say, post, callTool, DATA, type Page } from '../helpers.ts';
import { GLOBAL_MEMORY_DIR } from '../../playwright.config.ts';

const reply = (page: Page, start: string) => page.locator('#log div:not(.user)').filter({ hasText: new RegExp(`^${start}`) });
const panes = (page: Page) => page.locator('#askPanes .ask-pane');
const paneOf = (page: Page) => page.locator('#askPanes .ask-pane:not([hidden])');
const railTab = (page: Page, n: number) => page.locator('#askRail .ask-tab').filter({ hasText: new RegExp(`^${n}$`) });
const pill = (page: Page) => page.locator('#askPill');
const dlg = (page: Page) => page.locator('#askDlg');

// ---- global memory promotes: staged like memory.spec.ts, cleaned up after every test ----
const globalFile = (name: string) => join(GLOBAL_MEMORY_DIR, name);
const listed = async (page: Page) => ((await (await page.request.get('/api/memory-promotes')).json()).proposals ?? []) as { name: string; hash: string }[];
const stageGlobal = async (page: Page, ws: string, name: string) => {
  const src = join(DATA, 'workspaces', ws, 'promote-src.md');
  writeFileSync(src, `# rule\nthe ${name} rule\n`);
  const r = JSON.parse(await callTool(page, ws, 'memory_promote', { file: src, to: 'global', name: `${name}.md`, summary: `${name} summary` })) as { staged: boolean; name: string; hash: string };
  expect(r.staged).toBe(true);
  return r;
};
// Nothing staged may survive a test: the staging area is server-wide, shared with the next spec on this worker.
test.afterEach(async ({ page }) => {
  try { for (const p of await listed(page)) await post(page, '/api/memory-promotes/reject', { name: p.name, hash: p.hash }); } catch { /* the server is down: nothing to clean */ }
});

test('Q12-C: the first live ask opens the dialog centered, non-modal, without stealing the focus', async ({ page }) => {
  const name = uniq('adlgopen');
  const id = await createWs(page, name);
  await open(page, name);
  await page.locator('#dinput').click(); // the user is typing when the ask arrives
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(paneOf(page)).toContainText('arbiter wants Bash');
  await expect(dlg(page)).toBeVisible();
  await expect(page.locator('#askSub')).toHaveText('1 waiting');
  await expect(pill(page)).toHaveAttribute('aria-label', 'Questions, 1 waiting');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('dinput'); // no focus steal
  expect(await page.evaluate(() => document.querySelector('#askDlg')!.matches(':modal'))).toBe(false); // no dim layer
  await page.mouse.click(8, 8); // the empty graph corner outside the dialog: never closes it
  await expect(dlg(page)).toBeVisible();
  await expect(paneOf(page)).toContainText('arbiter wants Bash');
});

// Q15 FIT: the Questions dialog is a compact content-sized card: 600px wide, hanging from the pill
// slot, the 46px head with the 14px title, the 13.5/12 type and the command in its framed 11px block;
// the answer chips share one width (no stepped edges), the Other and Notes inputs stack one per row,
// and no placeholder is ever cut.
test('Q15 FIT: the compact card, the equal-width chips and the stacked inputs', async ({ page }) => {
  const name = uniq('adlgfit');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"npm test"}');
  const card = dlg(page);
  await expect(paneOf(page)).toContainText('arbiter wants Bash');
  const vp = (await page.viewportSize())!;
  const box = (await card.boundingBox())!;
  expect(Math.abs(box.width - 600)).toBeLessThanOrEqual(1); // the FIT width cap
  expect(Math.abs(vp.height - box.y - box.height - 98)).toBeLessThanOrEqual(1); // hanging from the raised pill's slot (60 + 34 + 4)
  expect(box.height).toBeLessThan(0.76 * vp.height); // the card wraps its content, not the tall frame
  expect(Math.abs((await card.locator('.dlg-head').boundingBox())!.height - 46)).toBeLessThanOrEqual(1);
  expect(Math.abs((await page.locator('#askRail').boundingBox())!.width - 46)).toBeLessThanOrEqual(1); // the book-edge rail keeps its width
  const tab1 = railTab(page, 1);
  await expect(tab1).toHaveClass(/on/); // the one ask's tab is the active one
  expect((await tab1.boundingBox())!.x - box.x).toBeGreaterThanOrEqual(3); // the amber tab breathes 4px off the card's left edge, never flush against it
  const style = (sel: string, props: string[]) => card.locator(sel).evaluate((e, p) => Object.fromEntries(p.map((k) => [k, getComputedStyle(e)[k as keyof CSSStyleDeclaration]])), props);
  expect(await style('.dlg-title', ['fontSize', 'fontWeight'])).toMatchObject({ fontSize: '14px', fontWeight: '600' });
  expect(await style('.dlg-sub', ['fontSize'])).toMatchObject({ fontSize: '12px' });
  const pane = paneOf(page);
  const paneStyle = (sel: string, props: string[]) => pane.locator(sel).first().evaluate((e, p) => Object.fromEntries(p.map((k) => [k, getComputedStyle(e)[k as keyof CSSStyleDeclaration]])), props);
  expect(await paneStyle('.ask-pt', ['fontSize', 'fontWeight'])).toMatchObject({ fontSize: '13.5px', fontWeight: '600' });
  expect(await paneStyle('pre', ['fontSize', 'fontFamily', 'backgroundColor', 'padding'])).toMatchObject({
    fontSize: '11px',
    fontFamily: '"JetBrains Mono", monospace',
    backgroundColor: 'rgb(10, 17, 24)', // the framed block on the dark field (--bg)
    padding: '8px 10px',
  });
  await pane.getByRole('button', { name: 'ALLOW' }).click();
  await expect(panes(page)).toHaveCount(0);

  const questions = [{ question: 'Which way?', header: 'Way', multiSelect: false, options: [
    { label: 'Left', description: 'the long way home' },
    { label: 'Right' },
    { label: 'Up and over the wall' }] }];
  await say(page, id, `perm AskUserQuestion ${JSON.stringify({ questions })}`);
  await expect(page.locator('#askPillN')).toHaveText('1'); // the session's second live ask only docks
  await pill(page).click();
  await expect(pane).toContainText('Which way?');
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready); // measure type with the UI font in place
  expect(await paneStyle('.ask-who', ['fontSize', 'fontWeight'])).toMatchObject({ fontSize: '12px', fontWeight: '400' });
  expect(await paneStyle('.q', ['fontSize', 'fontWeight'])).toMatchObject({ fontSize: '13.5px', fontWeight: '400' });
  expect(await paneStyle('.opts .ask-opt', ['fontSize', 'fontWeight'])).toMatchObject({ fontSize: '13px', fontWeight: '400' });
  expect(await paneStyle('.ask-opt small', ['fontSize'])).toMatchObject({ fontSize: '12px' });
  // amendment 1: the answer chips share one width, no stepped left or right edge between them
  const optWs = await pane.locator('.opts .ask-opt').evaluateAll((xs) => xs.map((x) => Math.round(x.getBoundingClientRect().width)));
  expect(Math.max(...optWs) - Math.min(...optWs)).toBeLessThanOrEqual(1);
  // amendment 2: Other and Notes sit on separate rows, both full-width
  const [other, notes] = await Promise.all([pane.getByPlaceholder('Other…'), pane.getByPlaceholder('Notes for the agent (optional)…')].map((l) => l.boundingBox()));
  expect(Math.abs(other!.x - notes!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(other!.width - notes!.width)).toBeLessThanOrEqual(1);
  expect(notes!.y).toBeGreaterThanOrEqual(other!.y + other!.height);
  // no truncated placeholder: the rendered text fits the input's row
  const whole = await pane.getByPlaceholder('Notes for the agent (optional)…').evaluate((e) => {
    const s = getComputedStyle(e);
    const span = document.createElement('span');
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'letterSpacing'] as const) span.style[k] = s[k];
    span.style.whiteSpace = 'pre';
    span.textContent = (e as HTMLInputElement).placeholder;
    document.body.append(span);
    const need = span.getBoundingClientRect().width;
    span.remove();
    return { need, have: e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) };
  });
  expect(whole.need + 2).toBeLessThanOrEqual(whole.have);
  await pane.getByRole('button', { name: 'SKIP' }).click();
  await expect(panes(page)).toHaveCount(0);
});

// The head's dock-to-pill button: the same collapse as Escape and the close cross, nothing lost.
test('the dock button collapses the card to the pill, the pill brings it back', async ({ page }) => {
  const name = uniq('adlgdockbtn');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"ls"}');
  const dock = dlg(page).locator('#askDock');
  await expect(paneOf(page)).toContainText('arbiter wants Bash');
  await expect(dock).toBeVisible();
  await expect(dock).toHaveAttribute('aria-label', 'Collapse to the pill');
  const chev = await dock.evaluate((e) => { // the chevron paints inside its seat: base.css pins every bare svg to the viewport
    const s = e.querySelector('svg')!;
    const b = s.getBoundingClientRect(), r = e.getBoundingClientRect();
    return { w: b.width, in: b.x >= r.x && b.y >= r.y && b.right <= r.right && b.bottom <= r.bottom };
  });
  expect(chev.w).toBe(18);
  expect(chev.in).toBe(true);
  await dock.click();
  await expect(dlg(page)).not.toBeVisible(); // collapsed, like Esc
  await expect(pill(page)).toBeVisible(); // the questions stay docked, the pill counts them
  await expect(page.locator('#askPillN')).toHaveText('1');
  await pill(page).click();
  await expect(dlg(page)).toBeVisible();
  await expect(paneOf(page)).toContainText('arbiter wants Bash');
  await paneOf(page).getByRole('button', { name: 'ALLOW' }).click();
  await expect(panes(page)).toHaveCount(0);
});

// The bottom-left corner stacks bottom-up: the status line, the graph hint, then the docked pill raised
// clear above both. Nothing intersects, and the two fixed lines never move for the pill.
test('the raised pill clears the status line and the graph hint: three layers, zero intersections', async ({ page }) => {
  const name = uniq('adlgstatus');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(paneOf(page)).toContainText('arbiter wants Bash');
  await page.keyboard.press('Escape'); // collapse the card: the pill takes its raised slot
  const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
  const inter = async (a: string, b: string) => {
    const [p, s] = [await box(a), await box(b)];
    return Math.max(0, Math.min(p.x + p.width, s.x + s.width) - Math.max(p.x, s.x)) * Math.max(0, Math.min(p.y + p.height, s.y + s.height) - Math.max(p.y, s.y));
  };
  await expect(pill(page)).toBeVisible();
  expect(await inter('#askPill', '#status')).toBe(0); // the pill never covers the status text
  expect(await inter('#askPill', '#hint')).toBe(0); // nor the DRAG TO PAN hint
  expect(await inter('#status', '#hint')).toBe(0); // the two fixed lines never moved for the pill
  const vp = (await page.viewportSize())!;
  const [p, s, hint] = [await box('#askPill'), await box('#status'), await box('#hint')];
  expect(p.y).toBeLessThanOrEqual(hint.y - 1); // the pill sits fully above the hint line, not beside it
  expect(Math.abs(s.x - 16)).toBeLessThanOrEqual(1); // the strip keeps its corner, no shift class any more
  expect(hint.y - (p.y + p.height)).toBeGreaterThanOrEqual(8); // the pill clears the hint line with air to spare, its outline never grazes it
  expect(Math.abs(vp.height - (p.y + p.height) - 60)).toBeLessThanOrEqual(1); // the eyeballed slot: 10px above the hint's top (36 + 14)
  await pill(page).click();
  await paneOf(page).getByRole('button', { name: 'ALLOW' }).click();
  await expect(panes(page)).toHaveCount(0);
  await expect(pill(page)).toBeHidden();
  const back = await box('#status');
  expect(Math.abs(back.x - 16)).toBeLessThanOrEqual(1); // the strip never moved while the pill came and went
  expect(Math.abs(back.y - s.y)).toBeLessThanOrEqual(1);
});

// The promote pane's Approve runs the busyClick pending, the same honest-pending pattern as the
// runners and connections pins: the spinner-only glyph in the frozen label-width seat, its pair
// locked, one POST per decision.
test('the promote pane shows the spinner-only pending while its decision is in flight', async ({ page }) => {
  const name = uniq('adlgspin');
  const ws = await createWs(page, name);
  await open(page, name);
  const r = await stageGlobal(page, ws, uniq('rule-spin'));
  const pane = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  const pair = pane.locator('.btn-pair');
  const approve = pair.getByRole('button', { name: 'Approve' });
  await expect(approve).toBeEnabled(); // the staged text is on screen
  const seat = Math.round((await approve.boundingBox())!.width); // the label-width seat at rest
  let release = () => {};
  let posts = 0;
  page.on('request', (rq) => { if (rq.url().includes('/api/memory-promotes/approve')) posts++; });
  await page.route(/\/api\/memory-promotes\/approve/, async (route) => { await new Promise<void>((res) => (release = res)); await route.continue(); });
  await approve.click();
  const spin = pair.locator('.btn.pri'); // class-stable while the label is the spinning glyph
  const rest = pair.locator('.btn.warn');
  await expect(spin).toBeDisabled();
  await expect(spin).toHaveAttribute('aria-busy', 'true');
  await expect(spin).toHaveText('↻'); // spinner-only pending, no words
  await expect(spin.locator('.spinning')).toHaveCSS('animation-name', 'spin');
  expect(Math.abs((await spin.boundingBox())!.width - seat), 'the spinner rides inside the label-width seat, no glyph-square jump').toBeLessThanOrEqual(1);
  await expect(rest).toBeDisabled(); // the pair locks for the flight
  await expect(rest).toHaveAttribute('aria-busy', 'true');
  await spin.dispatchEvent('click'); // a stray click during the flight
  release();
  await expect(pane).toHaveCount(0); // the decided event removes the pane
  expect(posts).toBe(1); // one POST, not two
  expect(readFileSync(globalFile(r.name), 'utf-8')).toBe(`# rule\nthe ${r.name.replace('.md', '')} rule\n`);
});

// One session holds only one pending ask at a time (the fake runs a script's lines in order), so a
// test that needs two asks at once gives the second to a spawned agent whose task is its perm script.
const spawnAsker = (page: Page, id: string) => say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'asker', task: 'perm Write {"file_path":"/tmp/a","content":"b"}' })}`);

test('a second live ask opens the dialog again by itself: the pill counts both, no stacking', async ({ page }) => {
  const name = uniq('adlgdock');
  const id = await createWs(page, name);
  await open(page, name);
  await spawnAsker(page, id);
  await expect(panes(page)).toHaveCount(1); // the spawned agent's ask is a live one
  await expect(paneOf(page)).toContainText(/wants Write/); // the spawned agent's id carries its suffix
  await expect(dlg(page)).toBeVisible();
  await dlg(page).locator('.dlg-x').click(); // Esc and the cross collapse to the pill
  await expect(dlg(page)).not.toBeVisible();
  await expect(pill(page)).toBeVisible();
  await expect(page.locator('#askPillN')).toHaveText('1');
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(panes(page)).toHaveCount(2);
  await expect(dlg(page)).toBeVisible(); // every live ask opens the dialog, not only the first of a page session
  await expect(railTab(page, 2)).toHaveClass(/on/); // on the first unopened tab: the arriving ask
  await expect(page.locator('#askSub')).toHaveText('2 waiting');
  await expect(page.locator('dialog[open]')).toHaveCount(1); // one dialog, no stacking
  await page.keyboard.press('Escape'); // Esc collapses again, nothing is lost
  await expect(dlg(page)).not.toBeVisible();
  await expect(page.locator('#askPillN')).toHaveText('2');
  await pill(page).click(); // the pill brings the same tabs back
  await expect(dlg(page)).toBeVisible();
  await expect(panes(page)).toHaveCount(2);
});

test('the pill dot marks an ask that docked behind the open dialog, the pill opens the dialog on the first unopened tab', async ({ page }) => {
  const name = uniq('adlgdot');
  const id = await createWs(page, name);
  await open(page, name);
  await spawnAsker(page, id);
  await expect(panes(page)).toHaveCount(1);
  await expect(dlg(page)).toBeVisible();
  await expect(pill(page)).not.toHaveClass(/unopened/); // the auto-opened ask was seen
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(panes(page)).toHaveCount(2);
  await expect(railTab(page, 1)).toHaveClass(/on/); // the open dialog keeps its tab: the newcomer docks behind it
  await expect(pill(page)).toHaveClass(/unopened/); // the docked ask was never opened: the amber dot
  await page.keyboard.press('Escape'); // collapse with the unseen tab still waiting
  await pill(page).click();
  const tab2 = railTab(page, 2);
  await expect(tab2).toHaveClass(/on/); // the first unopened tab is the active one
  await expect(paneOf(page)).toContainText('wants Bash');
  await expect(tab2).toBeFocused(); // the pill focuses the tab it selects
  await expect(pill(page)).not.toHaveClass(/unopened/); // every tab has been opened: the dot is gone
});

test('one AskUserQuestion with two questions: two tabs, one visible pane, one answer posts both', async ({ page }) => {
  const name = uniq('adlg2q');
  const id = await createWs(page, name);
  await open(page, name);
  const questions = [
    { question: 'Pick one', header: 'H1', multiSelect: false, options: [{ label: 'One' }] },
    { question: 'Pick two', header: 'H2', multiSelect: false, options: [{ label: 'Two' }] },
  ];
  await say(page, id, `perm AskUserQuestion ${JSON.stringify({ questions })}`);
  const pane1 = panes(page).nth(0), pane2 = panes(page).nth(1);
  await expect(page.locator('#askRail .ask-tab')).toHaveCount(2);
  await expect(panes(page)).toHaveCount(2);
  await expect(paneOf(page)).toHaveCount(1); // exactly one pane is visible
  await expect(pane1).toBeVisible();
  await expect(pane2).toBeHidden();
  await expect(railTab(page, 1)).toHaveClass(/on/);
  await railTab(page, 2).click();
  await expect(pane2).toBeVisible();
  await expect(pane1).toBeHidden();
  // ANSWER stays disabled until every question of the reqId has an answer, in both panes at once
  const answer1 = pane1.locator('.btn-pair button', { hasText: 'ANSWER' });
  const answer2 = pane2.locator('.btn-pair button', { hasText: 'ANSWER' });
  await expect(answer2).toBeDisabled();
  await pane2.getByRole('button', { name: /^Two$/ }).click();
  await expect(answer2).toBeDisabled(); // the first question still has no answer
  await expect(answer1).toBeDisabled(); // the panes share one reqId
  await railTab(page, 1).click();
  await pane1.getByRole('button', { name: /^One$/ }).click();
  await expect(answer1).toBeEnabled();
  await expect(answer2).toBeEnabled();
  await answer1.click();
  await expect(panes(page)).toHaveCount(0);
  const input = { questions, answers: { 'Pick one': 'One', 'Pick two': 'Two' }, annotations: {} };
  await expect(reply(page, 'allow')).toHaveText(`allow ${JSON.stringify(input)}`); // one /api/answer carried both
});

test('a staged promote: Approve waits for the staged text, Reject removes the pane and the pill', async ({ page }) => {
  const name = uniq('adlgprom');
  const ws = await createWs(page, name);
  await open(page, name);
  await page.route(/\/api\/memory-promotes\/files/, async (route) => { await page.waitForTimeout(700); await route.continue(); }); // hold the staged text back
  const r = await stageGlobal(page, ws, uniq('rule-pane'));
  const pane = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  await expect(pane).toBeVisible();
  await expect(dlg(page)).toBeVisible(); // a live promote is an ask: the dialog opened on it
  await expect(pill(page)).toHaveClass(/promote/); // the amber tint while a promote waits
  const approve = pane.getByRole('button', { name: 'Approve' });
  await expect(approve).toBeDisabled(); // the staged text must be on screen first
  await expect(approve).toBeEnabled(); // the file loaded, the decision is open
  const [rw, tw] = [await pane.getByPlaceholder('Reason (optional)').boundingBox(), await pane.locator('.mp-text').boundingBox()];
  expect(Math.abs(rw!.width - tw!.width)).toBeLessThanOrEqual(1); // the Reason input spans the pane like the staged-text box above it
  await pane.getByRole('button', { name: 'Reject' }).click();
  await expect(pane).toHaveCount(0); // the decided event removes the pane
  await expect(pill(page)).toBeHidden(); // the pill went with it, no tint left behind
  expect(existsSync(globalFile(r.name))).toBe(false); // the global tier never saw it
  expect(await listed(page)).toEqual([]);
});

test('the promote pane is busy-locked while its decision is in flight: a double click sends one request', async ({ page }) => {
  const name = uniq('adlgbusy');
  const ws = await createWs(page, name);
  await open(page, name);
  const r = await stageGlobal(page, ws, uniq('rule-busy'));
  const pane = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  await expect(pane).toBeVisible();
  const pair = pane.locator('.btn-pair');
  await expect(pair.getByRole('button', { name: 'Approve' })).toBeEnabled(); // the staged text is on screen
  let posts = 0;
  await page.route(/\/api\/memory-promotes\/approve/, async (route) => { posts++; await page.waitForTimeout(500); await route.continue(); });
  await pair.getByRole('button', { name: 'Approve' }).dblclick();
  const spin = pair.locator('.btn.pri'); // class-stable while the label is the spinning glyph
  const rest = pair.locator('.btn.warn');
  await expect(spin).toBeDisabled(); // locked while the POST is in flight
  await expect(spin).toHaveAttribute('aria-busy', 'true');
  await expect(rest).toBeDisabled(); // the pair locks together
  await expect(rest).toHaveAttribute('aria-busy', 'true');
  await expect(pane).toHaveCount(0); // the decided event removes the pane
  expect(posts).toBe(1); // one decision per promote, not one per click
  expect(readFileSync(globalFile(r.name), 'utf8')).toBe(`# rule\nthe ${r.name.replace('.md', '')} rule\n`);
  await expect(pill(page)).toBeHidden(); // nothing waits any more: no tint, no pill
});

test('the standalone Memory dialog is gone: no menu entry, no #memory element, the pane decides alone', async ({ page }) => {
  const name = uniq('adlgmem');
  const ws = await createWs(page, name);
  await open(page, name);
  const r = await stageGlobal(page, ws, uniq('rule-mem'));
  const pane = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  await expect(pane).toBeVisible();
  await expect(pill(page)).toHaveClass(/promote/);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Memory…' })).toHaveCount(0); // the menu entry is gone
  await page.keyboard.press('Escape'); // close the menu
  await expect(page.locator('#memory')).toHaveCount(0); // the dialog element is gone from the DOM
  await pane.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(pane).toHaveCount(0); // the decided event removes the pane
  await expect(pill(page)).toBeHidden();
  expect(readFileSync(globalFile(r.name), 'utf8')).toBe(`# rule\nthe ${r.name.replace('.md', '')} rule\n`);
});

test('reload mid-ask: the pending ask docks quietly, the count is kept', async ({ page }) => {
  const name = uniq('adlgreload');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(dlg(page)).toBeVisible();
  await page.reload();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(dlg(page)).not.toBeVisible(); // the replayed ask never auto-opens
  await expect(pill(page)).toBeVisible();
  await expect(page.locator('#askPillN')).toHaveText('1');
  expect(await page.evaluate(() => (window as any).askInfo())).toMatchObject({ count: 1, open: false, unopened: 1 });
  await pill(page).click(); // the docked ask is still answerable
  await paneOf(page).getByRole('button', { name: 'ALLOW' }).click();
  await expect(panes(page)).toHaveCount(0);
  await expect(reply(page, 'allow')).toHaveText('allow {"command":"ls"}');
});

test('the ask page state is per workspace: a switch swaps it, each workspace keeps its own pill, dot and active tab', async ({ page }) => {
  const aName = uniq('adlgswa'), a = await createWs(page, aName);
  const bName = uniq('adlgswb'), b = await createWs(page, bName);
  await open(page, aName);
  // A: the spawned agent's ask opens the dialog (the session must be free to spawn, so it goes before A's own perm), a second live ask opens it again after a dock; tab 1 stays the active one
  await spawnAsker(page, a);
  await expect(panes(page)).toHaveCount(1);
  await expect(dlg(page)).toBeVisible();
  await page.keyboard.press('Escape'); // dock: A saw this ask
  await say(page, a, 'perm Bash {"command":"ls"}');
  await expect(panes(page)).toHaveCount(2);
  await expect(page.locator('#askPillN')).toHaveText('2');
  await expect(dlg(page)).toBeVisible(); // the second live ask reopens the dialog on itself
  await expect(railTab(page, 2)).toHaveClass(/on/); // the first unopened tab: the arriving ask
  await expect(pill(page)).not.toHaveClass(/unopened/); // the reopened dialog showed the second ask
  await railTab(page, 1).click(); // A leaves tab 1 as its own active one
  await page.keyboard.press('Escape');
  await expect(pill(page)).not.toHaveClass(/unopened/); // both seen: no dot in A
  // B: its own live ask opens the dialog there, its own state
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(panes(page)).toHaveCount(0); // A's panes left with A
  await expect(pill(page)).toBeHidden();
  await say(page, b, 'perm Bash {"command":"pwd"}');
  await expect(dlg(page)).toBeVisible();
  await expect(paneOf(page)).toContainText(/wants Bash/);
  await page.keyboard.press('Escape'); // dock: B saw its own ask
  // back to A: its own count and seen tabs come back, its ask replays docked on its own active tab
  await tab(page, aName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(dlg(page)).not.toBeVisible(); // a replayed ask never auto-opens
  await expect(page.locator('#askPillN')).toHaveText('2');
  await expect(pill(page)).not.toHaveClass(/unopened/); // A's seen state survived the switches
  await pill(page).click();
  await expect(railTab(page, 1)).toHaveClass(/on/); // A's own active tab
  await page.keyboard.press('Escape');
  // back to B: one ask, seen, docked as it was
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(dlg(page)).not.toBeVisible();
  await expect(page.locator('#askPillN')).toHaveText('1');
  await expect(pill(page)).not.toHaveClass(/unopened/);
  // the dialog state is per workspace too: B leaves it open, A is docked so the switch closes it, back on B it opens again
  await pill(page).click();
  await expect(dlg(page)).toBeVisible();
  await tab(page, aName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(dlg(page)).not.toBeVisible(); // A docked: the dialog closed on the switch
  await expect(page.locator('#askPillN')).toHaveText('2');
  await tab(page, bName).click();
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(dlg(page)).toBeVisible(); // B left it open: its replay reopens it
  await expect(paneOf(page)).toContainText(/wants Bash/);
  await expect(railTab(page, 1)).toHaveClass(/on/);
});

test('the answer lock: a double click on ANSWER sends exactly one /api/answer', async ({ page }) => {
  const name = uniq('adlglock');
  const id = await createWs(page, name);
  await open(page, name);
  const questions = [{ question: 'One?', header: 'H', multiSelect: false, options: [{ label: 'Yes' }] }];
  await say(page, id, `perm AskUserQuestion ${JSON.stringify({ questions })}`);
  const pane = paneOf(page);
  await pane.getByRole('button', { name: /^Yes$/ }).click();
  await expect(pane.getByRole('button', { name: 'ANSWER' })).toBeEnabled();
  const posts: string[] = [];
  page.on('request', (rq) => { if (rq.url().includes('/api/answer')) posts.push(rq.postData() ?? ''); });
  await pane.getByRole('button', { name: 'ANSWER' }).dblclick();
  await expect(panes(page)).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toContain('"allow":true');
  await expect(reply(page, 'allow')).toHaveText(`allow ${JSON.stringify({ questions, answers: { 'One?': 'Yes' }, annotations: {} })}`);
});

test('the answer lock: a double click on ALLOW sends exactly one /api/answer', async ({ page }) => {
  const name = uniq('adlglock2');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"pwd"}');
  const pane = paneOf(page);
  await expect(pane).toContainText('wants Bash');
  const posts: string[] = [];
  page.on('request', (rq) => { if (rq.url().includes('/api/answer')) posts.push(rq.postData() ?? ''); });
  await pane.getByRole('button', { name: 'ALLOW' }).dblclick();
  await expect(panes(page)).toHaveCount(0);
  expect(posts).toHaveLength(1);
  await expect(reply(page, 'allow')).toHaveText('allow {"command":"pwd"}');
});
