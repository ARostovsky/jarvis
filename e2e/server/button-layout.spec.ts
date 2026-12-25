import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, uniq, say, post, callTool, DATA, type Page } from '../helpers.ts';
import { GLOBAL_MEMORY_DIR } from '../../playwright.config.ts';

// A global memory promote staged by the family tests must not outlive them: the staging area is server-wide.
test.afterEach(async ({ page }) => {
  try { for (const p of await listedPromotes(page)) await post(page, '/api/memory-promotes/reject', { name: p.name, hash: p.hash }); } catch { /* the server is down: nothing to clean */ }
});
const listedPromotes = async (page: Page) => ((await (await page.request.get('/api/memory-promotes')).json()).proposals ?? []) as { name: string; hash: string }[];

const arbiter = (page: import('@playwright/test').Page) => page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
const box = (page: import('@playwright/test').Page, sel: string) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return { t: r.top, b: r.bottom, l: r.left, r: r.right, w: (e as HTMLElement).offsetWidth }; });
// Centre of the label text, measured with a Range, minus the centre of the button.
const labelOff = (page: import('@playwright/test').Page, sel: string) => page.locator(sel).evaluate((e) => {
  const rg = document.createRange(); rg.selectNodeContents(e.firstChild!);
  const t = rg.getBoundingClientRect(), b = e.getBoundingClientRect(), ls = parseFloat(getComputedStyle(e).letterSpacing) || 0;
  return (t.left + (t.right - ls - t.left) / 2) - (b.left + b.width / 2); // the last letter's spacing is trailing air, not ink
});

test('input row: buttons share size and one spacing, one-line and tall drafts', async ({ page }) => {
  await page.goto('/');
  const name = uniq('btnrow');
  await createWs(page, name);
  await open(page, name);
  await arbiter(page);
  await page.evaluate(() => { document.getElementById('mic')!.hidden = false; }); // voice is off in this server
  await page.fill('#dinput', 'one line');
  const row = await box(page, '#direct'), send = await box(page, '#send'), mic = await box(page, '#mic'), ta = await box(page, '#dinput');
  expect(send.w).toBe(mic.w);
  for (const id of ['#send', '#mic']) expect(await page.locator(id).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true); // the label fits
  const gapBetween = mic.l - send.r, gapRight = row.r - mic.r, gapTop = send.t - row.t - 1 /* border */, gapBottom = row.b - send.b;
  expect(Math.abs(gapRight - gapBetween)).toBeLessThanOrEqual(2);
  expect(gapTop).toBeGreaterThanOrEqual(4);
  expect(Math.abs(gapTop - gapBottom)).toBeLessThanOrEqual(2);
  expect(Math.abs(gapBottom - gapBetween)).toBeLessThanOrEqual(2);
  expect(ta.b - ta.t).toBeCloseTo(send.b - send.t, 0); // one-line textarea as tall as the buttons
  const line = await page.locator('#dinput').evaluate((t: HTMLTextAreaElement) => { const r = t.getBoundingClientRect(), s = getComputedStyle(t), lh = parseFloat(s.lineHeight); return r.top + parseFloat(s.paddingTop) + lh / 2; });
  expect(Math.abs(line - (send.t + send.b) / 2)).toBeLessThanOrEqual(3);
  expect(Math.abs(await labelOff(page, '#send'))).toBeLessThanOrEqual(2);
  expect(Math.abs(await labelOff(page, '#mic'))).toBeLessThanOrEqual(2);
  await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/input-one.png` : undefined, clip: { x: 0, y: Math.max(0, row.t - 20), width: (await page.viewportSize())!.width, height: row.b - row.t + 30 } });

  await page.fill('#dinput', Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'));
  const tall = await box(page, '#direct'), sendT = await box(page, '#send'), taT = await box(page, '#dinput');
  expect(sendT.b - sendT.t).toBe(send.b - send.t);
  expect(Math.abs(taT.b - sendT.b)).toBeLessThanOrEqual(1); // buttons pinned to the textarea's bottom edge
  expect(Math.abs(tall.b - sendT.b - gapBottom)).toBeLessThanOrEqual(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/input-tall.png`, clip: { x: 0, y: tall.t - 20, width: (await page.viewportSize())!.width, height: tall.b - tall.t + 30 } });
});

test('archived list: a /workspaces poll keeps the rows and the scroll position', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('/');
  await page.waitForFunction('archivedSig !== ""'); // renderArchived ran once, so its signature is set (a response only says the headers arrived)
  await page.evaluate(() => {
    const list = document.getElementById('archivedList')!;
    list.innerHTML = Array.from({ length: 150 }, (_, i) => `<div>row ${i}</div>`).join('');
    (document.getElementById('archived') as HTMLDialogElement).showModal();
    list.scrollTop = list.scrollHeight;
  });
  const before = await page.evaluate(() => document.getElementById('archivedList')!.scrollTop);
  expect(before).toBeGreaterThan(0); // a list that cannot scroll would pass trivially
  await page.waitForResponse((r) => r.url().endsWith('/api/workspaces')); // the next 2 s poll
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => document.getElementById('archivedList')!.scrollTop)).toBe(before);
});

for (const id of ['archived', 'runners', 'connections']) {
  test(`dialog ${id}: the X stays in view while a long body scrolls, and closes the dialog`, async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.goto('/');
    const scrolled = await page.evaluate((d) => {
      // the Runners dialog is a master-detail now: give it its scrollable list, the rest scrolls nothing
      let list;
      if (d === 'runners') {
        const host = document.getElementById('runnerBody')!;
        host.innerHTML = '<div class="md"><div class="md-list"></div><div class="md-detail"></div></div>';
        list = host.querySelector('.md-list')!;
      } else {
        list = document.getElementById(d === 'archived' ? 'archivedList' : 'connList')!;
      }
      list.innerHTML = Array.from({ length: 150 }, (_, i) => `<div>row ${i}</div>`).join('');
      (document.getElementById(d) as HTMLDialogElement).showModal();
      list.scrollTop = list.scrollHeight;
      return list.scrollTop; // in the same task as the rows: the list is filled and measured in one task, so no poll can run in between
    }, id);
    // Connections keeps a CLOSE in its footer while its data list is empty (mockup F10, renderDetail in
    // connections.js), and this test injects rows into the DOM only, so the cross is addressed directly.
    const dlg = page.locator(`#${id}`), x = dlg.locator('.dlg-x');
    await expect(dlg.locator('.dlg-head button', { hasText: /^CLOSE$/ })).toHaveCount(0);
    expect(scrolled).toBeGreaterThan(0); // only the list scrolls
    expect(await dlg.evaluate((e) => e.scrollHeight <= e.clientHeight)).toBe(true); // not the dialog, so the header, its X and the actions stay put
    const [d, b] = [await dlg.boundingBox(), await x.boundingBox()];
    expect(b!.y).toBeGreaterThanOrEqual(d!.y); expect(b!.y + b!.height).toBeLessThanOrEqual(d!.y + 80); // still at the top
    if (process.env.SHOT_DIR) await dlg.screenshot({ path: `${process.env.SHOT_DIR}/dialog-x-${id}.png` });
    await x.click();
    await expect(dlg).not.toBeVisible();
  });
  test(`dialog ${id}: Esc closes only the dialog, the chat behind it stays open`, async ({ page }) => {
    await page.goto('/');
    const name = uniq('dlgesc');
    await createWs(page, name);
    await open(page, name);
    await arbiter(page);
    await expect(page.locator('#panel')).toHaveClass(/open/);
    await page.evaluate((d) => (document.getElementById(d) as HTMLDialogElement).showModal(), id);
    const ic = await page.locator(`#${id} .dlg-x svg`).boundingBox(); // with a chat open, body.panel-open svg must not shrink the icon
    expect(ic!.width).toBe(18); expect(ic!.height).toBe(18);
    expect(ic!.x).toBeGreaterThanOrEqual(0); expect(ic!.x + ic!.width).toBeLessThanOrEqual((await page.viewportSize())!.width);
    await page.keyboard.press('Escape');
    await expect(page.locator(`#${id}`)).not.toBeVisible();
    await expect(page.locator('#panel')).toHaveClass(/open/);
    await page.keyboard.press('Escape'); // no dialog: closes the chat as before
    await expect(page.locator('#panel')).not.toHaveClass(/open/);
  });
}

test('input row at 360px: SEND alone and with MIC keep the same narrow width', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto('/');
  const name = uniq('btnnarrow');
  await createWs(page, name);
  await open(page, name);
  await arbiter(page);
  const alone = await box(page, '#send'); // voice is off in this server: SEND only
  await page.evaluate(() => { document.getElementById('mic')!.hidden = false; });
  const send = await box(page, '#send'), mic = await box(page, '#mic');
  expect(alone.w).toBe(send.w);
  expect(send.w).toBe(mic.w);
  for (const id of ['#send', '#mic']) expect(await page.locator(id).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true); // the label fits
  expect(mic.r).toBeLessThanOrEqual(360);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/input-360.png`, clip: { x: 0, y: 700 - 120, width: 360, height: 120 } });
});

test('SEND idles with an empty box and is bright with a draft', async ({ page }) => {
  await page.goto('/');
  const name = uniq('sendidle');
  await createWs(page, name);
  await open(page, name);
  await arbiter(page);
  const look = () => page.locator('#send').evaluate((e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, shadow: s.boxShadow }; });
  await page.fill('#dinput', '');
  const idle = await look();
  if (process.env.SHOT_DIR) await page.locator('#direct').screenshot({ path: `${process.env.SHOT_DIR}/send-empty.png` });
  expect(idle.bg).toBe('rgba(0, 0, 0, 0)');
  expect(idle.shadow).toBe('none');
  await page.locator('#send').hover();
  await page.waitForTimeout(200);
  expect((await look()).shadow).toBe('none'); // hover on an empty box stays calm
  await page.fill('#dinput', 'hello');
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await look()).bg).toBe('rgb(79, 216, 255)'); // past the .12s transition
  const active = await look();
  if (process.env.SHOT_DIR) await page.locator('#direct').screenshot({ path: `${process.env.SHOT_DIR}/send-draft.png` });
  expect(active.shadow).not.toBe('none');
  await page.fill('#dinput', '');
  await expect.poll(look).toEqual(idle);
});

test('choice dialog: the footer bar of the .btn family, danger keeps the red outline, the confirm is rightmost', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const src = '/js/util/choose.js'; // a variable, so tsc does not try to resolve the served URL
    const { choose } = await import(src);
    void choose('LAYOUT', '', 'Classes and sizes of the family?', [
      { value: 'go', label: 'GO' },
      { value: 'del', label: 'DELETE', danger: true },
    ]);
  });
  const go = page.locator('#choiceButtons button', { hasText: /^GO$/ });
  const del = page.locator('#choiceButtons button', { hasText: /^DELETE$/ });
  const cancel = page.locator('#choiceButtons button', { hasText: /^CANCEL$/ });
  await expect(page.locator('#choice')).toBeVisible();
  await expect(page.locator('#choice')).toHaveClass(/warn/); // a danger choice keeps the amber frame on the dialog
  await expect(page.locator('#choice .dlg-foot #choiceButtons')).toBeVisible(); // the bar lives in the standard footer, like every other dialog
  expect(await page.locator('#choiceButtons').evaluate((e) => [...e.children].map((b) => b.textContent))).toEqual(['CANCEL', 'DELETE', 'GO']); // CANCEL leads, the caller's rest keeps its order, the confirm is rightmost
  await expect(go).toHaveClass('btn pri'); // the last plain choice takes the confirm seat and the pri fill
  await expect(del).toHaveClass('btn warn');
  await expect(cancel).toHaveClass('btn'); // CANCEL stays the plain framed default
  const h = (b: import('@playwright/test').Locator) => b.evaluate((e) => e.getBoundingClientRect().height);
  expect(await h(go)).toBe(38); // --btn-h-lg: the footer tier of the family
  expect(await h(del)).toBe(38);
  expect(await h(cancel)).toBe(38);
  const [gb, fb] = [await go.boundingBox(), await page.locator('#choice .dlg-foot').boundingBox()];
  expect(Math.abs(gb!.x + gb!.width - (fb!.x + fb!.width - 20))).toBeLessThanOrEqual(1); // the group hugs the footer's right edge (its 20px inset)
  const warn = await del.evaluate((e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, bc: s.borderTopColor, c: s.color }; });
  expect(warn.bg).toBe('rgba(0, 0, 0, 0)'); // outline only, no fill
  expect(warn.bc).toBe('rgb(242, 120, 120)'); // --red: the solid reject border
  expect(warn.c).toBe('rgb(255, 157, 157)'); // --fail-text
  // .btn.sm keeps the 26px inline tier; .btn-pair keeps each button's own tier and content width
  const pair = await page.evaluate(() => {
    const row = document.createElement('div');
    row.className = 'btn-pair';
    row.append(Object.assign(document.createElement('button'), { className: 'btn sm', textContent: 'A' }), Object.assign(document.createElement('button'), { className: 'btn', textContent: 'BBBB' }));
    document.body.append(row);
    const [a, b] = [...row.children].map((x) => x.getBoundingClientRect());
    const rowRight = row.getBoundingClientRect().right;
    row.remove();
    return { sm: a.height, md: b.height, wa: a.width, wb: b.width, right: b.right, rowRight };
  });
  expect(pair.sm).toBe(26); // --btn-h-sm
  expect(pair.md).toBe(34);
  expect(pair.wa).toBeLessThan(pair.wb); // content-sized, no stretch
  expect(Math.abs(pair.right - pair.rowRight)).toBeLessThanOrEqual(1); // the row hugs its right edge
  await cancel.click();
  await expect(page.locator('#choice')).not.toBeVisible();
});

test('the ask dialog pair and the promote pane wear the .btn family', async ({ page }) => {
  await page.goto('/');
  const name = uniq('btnfamily');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'perm Bash {"command":"ls"}');
  const allow = page.locator('#askPanes .btn-pair button', { hasText: 'ALLOW' });
  const deny = page.locator('#askPanes .btn-pair button', { hasText: 'DENY' });
  await expect(allow).toBeVisible(); // the first live ask opened the dialog
  await expect(allow).toHaveClass('btn pri');
  await expect(deny).toHaveClass('btn warn');
  const h = (b: import('@playwright/test').Locator) => b.evaluate((e) => e.getBoundingClientRect().height);
  expect(await h(allow)).toBe(34); // --btn-h, the dialog tier of the family
  expect(await h(deny)).toBe(34);
  const [aw, dw, pw] = [await allow.boundingBox(), await deny.boundingBox(), await page.locator('#askPanes .ask-pane:not([hidden]) .btn-pair').boundingBox()];
  expect(dw!.x + dw!.width).toBeLessThanOrEqual(aw!.x); // DENY sits left of the ALLOW confirm
  expect(Math.abs(aw!.x + aw!.width - (pw!.x + pw!.width))).toBeLessThanOrEqual(1); // .btn-pair: the pair hugs the pane's right edge
  expect(aw!.width + dw!.width).toBeLessThan(pw!.width); // content-sized, no stretch
  const warn = await deny.evaluate((e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, bc: s.borderTopColor, c: s.color }; });
  expect(warn.bg).toBe('rgba(0, 0, 0, 0)'); // outline only, no fill
  expect(warn.bc).toBe('rgb(242, 120, 120)'); // --red: the solid reject border
  expect(warn.c).toBe('rgb(255, 157, 157)'); // --fail-text
  expect(await allow.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(79, 216, 255)'); // --cyan, the filled primary
  await deny.click(); // the arbiter's turn can only run the next script once this ask is answered
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);

  // the promote pane of the ask dialog: the same family, Approve the filled primary, Reject the red outline
  const src = join(DATA, 'workspaces', ws, 'promote-src.md');
  writeFileSync(src, '# rule\nthe family rule\n');
  await callTool(page, ws, 'memory_promote', { file: src, to: 'global', name: `${uniq('family')}.md`, summary: 'the family test' });
  // The promote pane docks (the perm ask above already spent this epoch's auto-open): open the dialog on it.
  await page.locator('#askPill').click();
  const pane = page.locator('#askPanes .ask-pane.memory-promote');
  const ap = pane.getByRole('button', { name: 'Approve', exact: true });
  const rj = pane.getByRole('button', { name: 'Reject', exact: true });
  await expect(ap).toBeEnabled(); // the staged text is on screen, the decision is open
  await expect(ap).toHaveClass('btn pri');
  await expect(rj).toHaveClass('btn warn');
  expect(await h(ap)).toBe(34);
  expect(await h(rj)).toBe(34);
  expect(await rj.evaluate((e) => getComputedStyle(e).borderTopColor)).toBe('rgb(242, 120, 120)');
});
