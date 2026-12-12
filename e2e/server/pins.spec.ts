import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, createWs, open, post, events, say, uniq, addFakeAgent, type Page } from '../helpers.ts';

// Pins belong to a project, and the specs of a worker share one server: every test opens a workspace on a project folder of its own, so its pins are its own.

const arbiter = (page: Page) => page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
const tag = (page: Page, text: string) => page.locator('#orbit .sat:not(.add)').filter({ hasText: text.toUpperCase() });
const addTag = async (page: Page) => { await page.locator('#orbit .zone-bg').first().hover({ position: { x: 2, y: 2 } }); return page.locator('#orbit .sat.add'); }; // the "+ PIN" tag shows only while the pointer is in the pins zone
const list = async (page: Page, ws: string): Promise<{ id: string; label: string; text: string }[]> => (await (await page.request.get(`/pins?ws=${ws}`)).json()).pins;
const add = async (page: Page, ws: string, text: string, label = '') => (await (await post(page, '/pins/add', { ws, text, label })).json()).id as string;
const sentTo = (ws: string, to: string) => events(ws).filter((e) => e.type === 'routed' && e.from === 'user' && e.to === to).map((e) => e.text);
const projectDir = () => mkdtempSync(join(tmpdir(), 'jarvis-pin-project-'));

async function openArbiter(page: Page, project = projectDir()) {
  const name = uniq('pn'), ws = await createWs(page, name, { project });
  await open(page, name);
  await arbiter(page);
  await expect(page.locator('#panel.open')).toHaveCount(1);
  await expect(page.locator('#log')).toContainText('cwd:'); // the selection is settled: a late select() would swap the composer text
  return { name, ws, project };
}

test('add through the dialog, click sends the text, a multi-line pin arrives intact, the draft stays', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('w'), multi = `echo\n${word} one\n${word} two`;
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '0'); // hidden at rest
  await addTag(page);
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '1'); // shown while the pointer is in the zone
  await page.mouse.move(2, 2);
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '0');
  await page.locator('#orbit .sat.add').focus(); // keyboard focus shows it too
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '1');
  await page.locator('#orbit .sat.add').blur();
  for (const [text, label] of [[`say ${word}`, word], [multi, '']]) {
    await (await addTag(page)).click();
    await page.fill('#pinText', text);
    await page.fill('#pinLabel', label);
    await page.locator('#pinForm button[value=ok]').click();
    await expect(page.locator('#pinDlg')).not.toHaveAttribute('open', ''); // a modal dialog makes the page behind it inert
  }
  await expect(tag(page, word).first()).toBeVisible();
  await page.fill('#dinput', 'my draft');
  await tag(page, word).first().click();
  await expect(page.locator('#orbit .sat.sent')).toHaveCount(1);
  await expect(page.locator('#log')).toContainText(word);
  await page.locator('#orbit .sat:not(.add)').filter({ hasText: 'ECHO' }).first().click();
  await expect.poll(() => sentTo(ws, 'arbiter')).toEqual([`say ${word}`, multi]);
  await expect(page.locator('#dinput')).toHaveValue('my draft');
});

test('a click while the arbiter is running queues the message and both replies show', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const a = uniq('qa'), b = uniq('qb');
  await add(page, ws, `sleep 800\nsay ${a}`, `slow${a}`); await add(page, ws, `say ${b}`, `fast${b}`);
  await page.reload();
  await arbiter(page);
  await tag(page, `slow${a}`).click();
  await expect(page.locator('#pstop')).toBeEnabled();
  await tag(page, `fast${b}`).click(); // still works while running
  await expect(page.locator('#log')).toContainText(a);
  await expect(page.locator('#log')).toContainText(b);
  expect(sentTo(ws, 'arbiter')).toHaveLength(2);
});

test('edit, move and delete from the context menu persist after a reload', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const x = uniq('ed'), idA = await add(page, ws, `say ${x}a`, `a${x}`), idB = await add(page, ws, `say ${x}b`, `b${x}`);
  await page.reload();
  await arbiter(page);
  await tag(page, `a${x}`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  await expect(page.locator('#pinText')).toHaveValue(`say ${x}a`);
  await page.fill('#pinText', `say ${x}c`);
  await page.fill('#pinLabel', `renamed${x}`);
  await page.locator('#pinForm button[value=ok]').click();
  await expect(tag(page, `renamed${x}`)).toBeVisible();
  await tag(page, `renamed${x}`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect.poll(async () => (await list(page, ws)).map((p) => p.id).filter((i) => i === idA || i === idB)).toEqual([idB, idA]);
  await page.reload();
  await arbiter(page);
  await expect(tag(page, `renamed${x}`)).toBeVisible();
  expect((await list(page, ws)).find((p) => p.id === idA)?.text).toBe(`say ${x}c`);
  await tag(page, `renamed${x}`).click({ button: 'right' }); // second of mine now: Move up must be offered
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(async () => (await list(page, ws)).map((p) => p.id).filter((i) => i === idA || i === idB)).toEqual([idA, idB]);
  await tag(page, `b${x}`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(tag(page, `b${x}`)).toHaveCount(0);
  await page.reload();
  await arbiter(page);
  await expect(tag(page, `b${x}`)).toHaveCount(0);
  await expect(tag(page, `renamed${x}`)).toBeVisible();
});

test('the orbit stays on Jarvis when another agent is selected, a click still reaches the arbiter, and a tag click neither selects nor drags a circle', async ({ page }) => {
  const { name, ws } = await openArbiter(page);
  const word = uniq('ag');
  await add(page, ws, `say ${word}`, `go${word}`);
  await addFakeAgent(page, ws, 'helper');
  await open(page, name);
  await arbiter(page);
  await expect(page.locator('#orbit')).toHaveCount(1);
  const around = async () => (await page.locator('#orbit').getAttribute('transform'))!;
  const jarvis = await around();
  expect(jarvis).toMatch(/^translate\(0 0\)/);
  await page.locator('#nodes .node').first().press('Enter'); // select the agent
  await expect(page.locator('#nodes .node.selected')).toHaveCount(1);
  await expect(page.locator('#orbit')).toHaveCount(1);
  expect(await around()).toBe(jarvis);
  // circle position (its transform) and the view box: the circle itself pulses, so its bounding box is no measure
  const placed = () => page.evaluate(() => `${document.querySelector('#nodes .node')!.getAttribute('style')}|${document.getElementById('view')!.getAttribute('viewBox')}`);
  let before = await placed();
  await expect.poll(async () => { const now = await placed(); const same = now === before; before = now; return same; }, { intervals: [150] }).toBe(true);
  await page.locator('#dinput').dblclick(); // lifts the read-only guard of an agent Jarvis leads
  await page.fill('#dinput', 'draft');
  await tag(page, `go${word}`).click();
  await expect.poll(() => sentTo(ws, 'arbiter')).toEqual([`say ${word}`]);
  expect(sentTo(ws, 'helper')).toEqual([]);
  // a drag that starts on a tag does not move the circle or pan the map, and the selection stays
  await expect(page.locator('#orbit .sat.sent')).toHaveCount(0);
  await tag(page, `go${word}`).hover();
  const box = (await tag(page, `go${word}`).boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  expect(await placed()).toBe(before);
  await expect(page.locator('#nodes .node.selected')).toHaveCount(1);
  await expect(page.locator('#dinput')).toHaveValue('draft');
});

test('a click with the chat closed sends to the arbiter', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('cl');
  await add(page, ws, `say ${word}`, `cl${word}`);
  await page.reload();
  await expect(tag(page, `cl${word}`)).toBeVisible();
  await page.locator('#pclose').click();
  await expect(page.locator('#panel.open')).toHaveCount(0);
  await tag(page, `cl${word}`).click();
  await expect.poll(() => sentTo(ws, 'arbiter')).toEqual([`say ${word}`]);
});

test('a permission card stays clickable and the orbit moves off it', async ({ page }) => {
  const word = uniq('pc');
  await page.setViewportSize({ width: 1100, height: 380 });
  const { ws } = await openArbiter(page);
  for (let i = 0; i < 10; i++) await add(page, ws, `say ${word}${i}`, `${word}${i}`);
  await page.reload();
  await expect(page.locator('#orbit .sat')).toHaveCount((await list(page, ws)).length + 1);
  const where = () => page.locator('#orbit .sat').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.right, r.bottom]; }));
  const hits = async (c: { x: number; y: number; width: number; height: number }) => (await where()).filter(([x0, y0, x1, y1]) => x0 < c.x + c.width && x1 > c.x && y0 < c.y + c.height && y1 > c.y).length;
  await say(page, ws, 'perm Bash {"command":"ls"}');
  const card = page.locator('#asks .ask');
  await expect(card).toContainText('arbiter wants Bash');
  const c = (await card.boundingBox())!;
  // the card appears after the orbit was drawn: the orbit must move off it, not only be placed well at first
  await expect.poll(() => hits(c)).toBe(0);
  await card.getByRole('button', { name: 'ALLOW' }).click();
  await expect(card).toHaveCount(0);
});

test('the keyboard focus stays on a tag after it is activated or moved, and pressing a tag closes an open menu', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('kf');
  await add(page, ws, `say ${word}a`, `a${word}`); await add(page, ws, `say ${word}b`, `b${word}`);
  await page.reload();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  await tag(page, `a${word}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#orbit .sat.sent')).toHaveCount(1);
  await expect.poll(focused).toContain(`A${word}`.toUpperCase());
  await tag(page, `a${word}`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect.poll(async () => (await list(page, ws)).findIndex((p) => p.label === `a${word}`) > (await list(page, ws)).findIndex((p) => p.label === `b${word}`)).toBe(true);
  await expect.poll(focused).toContain(`A${word}`.toUpperCase());
  await tag(page, `b${word}`).click({ button: 'right' });
  await expect(page.locator('#menu.open')).toHaveCount(1);
  await tag(page, `a${word}`).dispatchEvent('pointerdown');
  await expect(page.locator('#menu.open')).toHaveCount(0);
});

test('the pins routes refuse a foreign Origin and bad values', async ({ page }) => {
  for (const path of ['add', 'update', 'delete', 'reorder']) {
    const r = await page.request.post(`/pins/${path}`, { headers: { origin: 'http://evil.example' }, data: { text: 'x', id: 'x', ids: [] } });
    expect(r.status()).toBe(403);
  }
  const { ws } = await openArbiter(page);
  expect((await post(page, '/pins/update', { ws, id: 'pin-none', text: 'x' })).status()).toBe(404);
  expect((await post(page, '/pins/add', { ws, text: ' ' })).status()).toBe(400);
  expect((await post(page, '/pins/add', { ws, text: 'x'.repeat(4001) })).status()).toBe(400);
  expect((await post(page, '/pins/add', { ws, text: 'x', label: 'l'.repeat(41) })).status()).toBe(400);
  expect((await post(page, '/pins/add', { ws, text: 'x'.repeat(2_000_000) })).status()).toBe(413); // a body over the cap is not buffered
  expect((await post(page, '/pins/add', { ws: 'no-such-ws', text: 'x' })).status()).toBe(404);
  expect((await page.request.get('/pins?ws=no-such-ws')).status()).toBe(404);
});

test('a list holds 12 pins: the 13th is refused with a message in the dialog and 12 tags fit in the view', async ({ page }) => {
  const { ws } = await openArbiter(page);
  for (let i = 0; i < 12; i++) await add(page, ws, `say p${i}`, `pin number ${i}`);
  expect((await post(page, '/pins/add', { ws, text: 'x' })).status()).toBe(400);
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(12);
  await (await addTag(page)).click();
  await page.fill('#pinText', 'one too many');
  await page.locator('#pinForm button[value=ok]').click();
  await expect(page.locator('#pinErr')).toContainText('at most 12 pins');
  await expect(page.locator('#pinDlg')).toHaveAttribute('open', '');
  expect(await list(page, ws)).toHaveLength(12);
});

test('12 pins with the chat open at 1024x640 stay inside the window and clear of the chat panel', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  const { ws } = await openArbiter(page);
  for (let i = 0; i < 12; i++) await add(page, ws, `say p${i}`, `pin number ${i} long`);
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat')).toHaveCount(13);
  await expect.poll(async () => page.evaluate(() => {
    const pn = document.getElementById('panel')!.getBoundingClientRect();
    return [...document.querySelectorAll('#orbit .sat .plate')].filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.top < 0 || r.bottom > innerHeight || r.right > pn.left; }).length;
  })).toBe(0);
});

test('pins are per project: another project has its own, workspaces of one project share them, a switch swaps the orbit', async ({ page }) => {
  const one = projectDir(), two = projectDir(), word = uniq('pj');
  const a = await openArbiter(page, one);
  const sameName = uniq('ps'), sameWs = await createWs(page, sameName, { project: one });
  const otherName = uniq('po'), otherWs = await createWs(page, otherName, { project: two });
  const noName = uniq('pg'), noWs = await createWs(page, noName);
  await add(page, a.ws, `say ${word}`, `mine${word}`);
  // the server: same project shares, another project and a workspace without one do not
  expect((await list(page, sameWs)).map((p) => p.label)).toEqual([`mine${word}`]);
  expect(await list(page, otherWs)).toEqual([]);
  expect((await list(page, noWs)).some((p) => p.label === `mine${word}`)).toBe(false);
  await add(page, otherWs, 'say other', `other${word}`);
  expect((await list(page, a.ws)).map((p) => p.label)).toEqual([`mine${word}`]);
  // the page: a switch between the workspaces swaps the tags
  await page.reload();
  await expect(tag(page, `mine${word}`)).toBeVisible();
  await open(page, otherName);
  await expect(tag(page, `other${word}`)).toBeVisible();
  await expect(tag(page, `mine${word}`)).toHaveCount(0);
  await open(page, sameName);
  await expect(tag(page, `mine${word}`)).toBeVisible();
  await expect(tag(page, `other${word}`)).toHaveCount(0);
  // added in the one workspace, shown in the other of the same project after a reload
  await (await addTag(page)).click();
  await page.fill('#pinText', 'say shared');
  await page.fill('#pinLabel', `shared${word}`);
  await page.locator('#pinForm button[value=ok]').click();
  await expect(tag(page, `shared${word}`)).toBeVisible();
  await open(page, a.name);
  await expect(tag(page, `shared${word}`)).toBeVisible();
});

test('panning the map does not place the tags again, zooming does', async ({ page }) => {
  const word = uniq('pp'), a = await openArbiter(page);
  await add(page, a.ws, 'say pan', `pan${word}`);
  await page.reload();
  await expect(tag(page, `pan${word}`)).toBeVisible();
  // a render replaces the children of #orbit: a mark on a tag survives only while no render ran
  const kept = () => page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r((document.querySelector('#orbit .sat') as any)?.mark === 1), 50)))));
  const mark = () => page.evaluate(() => { (document.querySelector('#orbit .sat') as any).mark = 1; });
  await expect.poll(async () => { await mark(); return kept(); }, { intervals: [100] }).toBe(true); // late renders of the page load are over
  const vbox = () => page.evaluate(() => document.getElementById('view')!.getAttribute('viewBox'));
  const box = (await page.locator('#view').boundingBox())!;
  const spot = { x: box.x + box.width - 30, y: box.y + box.height - 30 }; // empty map: no circle, tag or panel
  const v0 = await vbox();
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x - 40, spot.y - 30, { steps: 5 });
  await page.mouse.up();
  expect(await vbox()).not.toBe(v0); // the map did pan
  expect(await kept()).toBe(true);
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.wheel(0, 300);
  await expect.poll(kept).toBe(false); // a zoom places them again
});
