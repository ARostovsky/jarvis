import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, createWs, open, post, events, say, uniq, addFakeAgent, type Page } from '../helpers.ts';
import type { Locator } from '@playwright/test';

// Pins belong to a project, and the specs of a worker share one server: every test opens a workspace on a project folder of its own, so its pins are its own.

const arbiter = (page: Page) => page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
const tag = (page: Page, text: string) => page.locator('#orbit .sat:not(.add)').filter({ hasText: text.toUpperCase() });
const addTag = async (page: Page) => { await page.locator('#orbit .col:has(.add) .zone-bg').first().hover({ position: { x: 2, y: 2 } }); return page.locator('#orbit .sat.add'); }; // the "+ PIN" tag shows only while the pointer is in the pins zone
const list = async (page: Page, ws: string): Promise<{ id: string; label: string; text: string; side?: string }[]> => (await (await page.request.get(`/api/pins?ws=${ws}`)).json()).pins;
const add = async (page: Page, ws: string, text: string, label = '') => (await (await post(page, '/api/pins/add', { ws, text, label })).json()).id as string;
const sentTo = (ws: string, to: string) => events(ws).filter((e) => e.type === 'routed' && e.from === 'user' && e.to === to).map((e) => e.text);
const projectDir = () => mkdtempSync(join(tmpdir(), 'jarvis-pin-project-'));
// A rebuilt tag is styled before it gets the focus back, so a lit side fades in from the dim level: wait for the fade to end before reading the opacity.
const settled = (loc: Locator) => expect.poll(() => loc.evaluate((e) => e.getAnimations().length)).toBe(0);

async function openArbiter(page: Page, project = projectDir()) {
  const name = uniq('pn'), ws = await createWs(page, name, { project });
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [ws]); // the arbiter's card rows are the settled-selection proof below, hidden by the off-by-default Agent run details toggle
  await open(page, name);
  await arbiter(page);
  await expect(page.locator('#panel.open')).toHaveCount(1);
  await expect(page.locator('#cwdrow')).toBeVisible(); // the real arbiter entry has a cwd; only the openLoading placeholder keeps it hidden
  await expect(page.locator('#cwdrow summary')).toHaveText('Working folder'); // the selection is settled: a late select() would swap the composer text
  await expect(page.locator('#taskrow')).toBeHidden(); // the arbiter's stored task is empty: its card has no Task row
  return { name, ws, project };
}

test('add through the dialog, click sends the text, a multi-line pin arrives intact, the draft stays', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('w'), multi = `echo\n${word} one\n${word} two`;
  await expect(page.locator('#orbit .orb-arc.hint')).toHaveCount(1); // no pins yet: a faint arc marks the zone, + PIN is not shown
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '0'); // hidden at rest
  await addTag(page);
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '1'); // shown while the pointer is in the zone
  await page.mouse.move(2, 2);
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '0');
  await page.keyboard.press('Shift'); // keyboard modality, so the focus counts as :focus-visible
  await page.locator('#orbit .sat.add').focus(); // keyboard focus shows it too
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '1');
  await page.locator('#orbit .sat.add').blur();
  for (const [text, label] of [[`say ${word}`, word], [multi, '']]) {
    await (await addTag(page)).click();
    await page.fill('#pinText', text);
    await page.fill('#pinLabel', label);
    await page.locator('#pinDlg button[value=ok]').click();
    await expect(page.locator('#pinDlg')).not.toHaveAttribute('open', ''); // a modal dialog makes the page behind it inert
  }
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-pin'))).toBe('add'); // the dialog gave the focus back to the rebuilt + PIN tag ...
  await page.mouse.move(2, 2); // ... which after a mouse add must not keep the side lit
  await settled(page.locator('#orbit .sat.add'));
  await expect(page.locator('#orbit .sat.add')).toHaveCSS('opacity', '0');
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
  await expect(tag(page, `slow${a}`)).toBeVisible({ timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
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
  await expect(tag(page, `a${x}`)).toBeVisible({ timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
  await tag(page, `a${x}`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  await expect(page.locator('#pinText')).toHaveValue(`say ${x}a`);
  await page.fill('#pinText', `say ${x}c`);
  await page.fill('#pinLabel', `renamed${x}`);
  await page.locator('#pinDlg button[value=ok]').click();
  await expect(tag(page, `renamed${x}`)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')).toContain(`RENAMED${x}`.toUpperCase()); // the rebuilt tag got the focus back ...
  await page.mouse.move(2, 2);
  await settled(tag(page, `renamed${x}`));
  await expect(tag(page, `renamed${x}`)).toHaveCSS('opacity', '0.4'); // ... which after a mouse edit does not keep the side lit
  await tag(page, `renamed${x}`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect.poll(async () => (await list(page, ws)).map((p) => p.id).filter((i) => i === idA || i === idB)).toEqual([idB, idA]);
  await page.reload();
  await arbiter(page);
  // as below: the reloaded page must re-fetch its pins before the orbit builds, slow on a starved host
  await expect(tag(page, `renamed${x}`)).toBeVisible({ timeout: 60_000 });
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
  // the pins re-fetch of the reloaded page, again: the orbit cannot build its sats before it answers
  await expect(tag(page, `renamed${x}`)).toBeVisible({ timeout: 60_000 });
});

test('the orbit stays on Jarvis when another agent is selected, a click still reaches the arbiter, and a tag click neither selects nor drags a circle', async ({ page }) => {
  const { name, ws } = await openArbiter(page);
  const word = uniq('ag');
  await add(page, ws, `say ${word}`, `go${word}`);
  await addFakeAgent(page, ws, 'helper');
  await open(page, name);
  await arbiter(page);
  await expect(page.locator('#orbit')).toHaveCount(1);
  expect(await page.locator('#orbit').getAttribute('transform')).toBeNull(); // no scale of its own: the orbit sits in world units around the origin, where Jarvis is
  const around = () => page.evaluate(() => { const b = (document.getElementById('orbit') as unknown as SVGGraphicsElement).getBBox(); return [b.x, b.y, b.width, b.height]; });
  const jarvis = await around();
  await page.locator('#nodes .node').first().press('Enter'); // select the agent
  await expect(page.locator('#nodes .node.selected')).toHaveCount(1);
  await expect(page.locator('#orbit')).toHaveCount(1);
  expect(await around()).toEqual(jarvis);
  expect(await page.locator('#orbit').getAttribute('transform')).toBeNull(); // getBBox ignores the group's own transform, so check that none moved it to the selected agent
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

test('a sent tag keeps the dark label also while the pointer rests on it', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('sk');
  await add(page, ws, `say ${word}`, `s${word}`);
  await page.reload();
  await arbiter(page);
  await expect(tag(page, `s${word}`)).toBeVisible({ timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
  // a click leaves the pointer on the tag, so the hover rule is live at the same time as the sent flash
  await tag(page, `s${word}`).click();
  const lbl = page.locator('#orbit .sat.sent .lbl');
  await expect(lbl).toHaveCount(1);
  await expect(lbl).toHaveCSS('fill', 'rgb(3, 20, 28)'); // --ink, not the light --text of the hover rule
});

test('a click with the chat closed sends to the arbiter', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('cl');
  await add(page, ws, `say ${word}`, `cl${word}`);
  await page.reload();
  await expect(tag(page, `cl${word}`)).toBeVisible({ timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
  await page.locator('#pclose').click();
  await expect(page.locator('#panel.open')).toHaveCount(0);
  await tag(page, `cl${word}`).click();
  await expect.poll(() => sentTo(ws, 'arbiter')).toEqual([`say ${word}`]);
});

// Where each tag sits in the orbit's own coordinates (the plate boxes), which no pan, zoom or view fit changes.
const slots = (page: Page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#orbit .sat:not(.add)')].map((e) => { const b = (e.querySelector('.plate') as SVGGraphicsElement).getBBox(); return [(e as HTMLElement).dataset.pin, [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 100) / 100)]; })));

// Where each tag is relative to the Jarvis circle, in world units (the screen offset from the orbit's origin over the map scale): the same for any zoom or fit, so it shows whether a tag moved relative to the circle.
const around = (page: Page) => page.evaluate(() => {
  const m = (document.getElementById('orbit') as unknown as SVGGraphicsElement).getScreenCTM()!, sc = (document.getElementById('view') as unknown as SVGGraphicsElement).getScreenCTM()!.a;
  return Object.fromEntries([...document.querySelectorAll('#orbit .sat:not(.add)')].map((e) => { const r = e.querySelector('.plate')!.getBoundingClientRect(); return [(e as HTMLElement).dataset.pin, [(r.x + r.width / 2 - m.e) / sc, (r.y + r.height / 2 - m.f) / sc].map((n) => Math.round(n))]; }));
});
const same = (a: Record<string, number[]>, b: Record<string, number[]>) => Object.keys(b).length === Object.keys(a).length && Object.keys(b).every((k) => a[k] && Math.abs(a[k][0] - b[k][0]) <= 1 && Math.abs(a[k][1] - b[k][1]) <= 1);

test('tags keep their places when agents come and go, and after a reload; the right ones are on the right', async ({ page }) => {
  await page.setViewportSize({ width: 2600, height: 1500 }); // wide, so nine tags and the agents fit without a crowded view
  const { ws, name } = await openArbiter(page);
  const ids: string[] = [];
  for (let i = 0; i < 9; i++) ids.push(await add(page, ws, `say p${i}`, `pin ${i}`));
  const order = [...ids.slice(0, 4), ...ids.slice(4)]; // 4 pins on the right, 5 on the left
  const sides = Object.fromEntries(ids.map((id, i) => [id, i < 4 ? 'right' : 'left']));
  expect((await post(page, '/api/pins/reorder', { ws, ids: order, sides })).ok()).toBe(true);
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(9, { timeout: 60_000 });
  await page.mouse.move(2, 2);
  const first = page.locator('#orbit .sat:not(.add)').first();
  await expect(first).toHaveCSS('opacity', '0.4'); // dimmed at rest ...
  await first.hover();
  await expect(first).toHaveCSS('opacity', '1'); // ... lit while the pointer is in its zone
  await first.click(); // a mouse click leaves the focus on the tag, which must not keep the side lit
  await expect(page.locator('#orbit .sat.sent')).toHaveCount(1);
  await expect(page.locator('#orbit .sat.sent')).toHaveCount(0); // the send has settled and the tag was rebuilt ...
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')).toContain('PIN 0'); // ... with the focus back on it
  await page.mouse.move(2, 2);
  await settled(first);
  await expect(first).toHaveCSS('opacity', '0.4');
  const base = await slots(page), rel = await around(page);
  const x = (id: string) => base[id][0];
  expect(ids.slice(0, 4).every((id) => x(id) > 0) && ids.slice(4).every((id) => x(id) < 0)).toBe(true);
  expect(ids.slice(0, 4).map((id) => base[id][1])).toEqual([...ids.slice(0, 4).map((id) => base[id][1])].sort((a, b) => a - b)); // saved order runs top to bottom
  for (const n of [3, 10]) {
    for (let i = 0; i < n - (n === 10 ? 3 : 0); i++) await addFakeAgent(page, ws, `ag${n}x${i}`);
    await open(page, name);
    await arbiter(page);
    await expect(page.locator('#nodes .node')).toHaveCount(n);
    await expect.poll(async () => same(await around(page), rel)).toBe(true); // the view refits and the circles settle; the tags stay put relative to Jarvis
    expect(await slots(page)).toEqual(base);
  }
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(9, { timeout: 60_000 });
  expect(await slots(page)).toEqual(base);
  expect(same(await around(page), rel)).toBe(true);
});

test('a tag can be dragged within its side and onto the other side; the place is saved, a click still sends', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const a = await add(page, ws, 'say a', 'aa'), b = await add(page, ws, 'say b', 'bb'), c = await add(page, ws, 'say c', 'cc');
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(3, { timeout: 60_000 });
  const centre = async (id: string) => { const l = page.locator(`#orbit .sat[data-pin="${id}"] .plate`); let prev = ''; let r = null as Awaited<ReturnType<typeof l.boundingBox>>; await expect.poll(async () => { r = await l.boundingBox(); const cur = JSON.stringify(r); const same = r !== null && cur === prev; prev = cur; return same; }, { intervals: [150] }).toBe(true); return { x: r!.x + r!.width / 2, y: r!.y + r!.height / 2 }; }; // the orbit is rebuilt and the circles settle after a drop: wait for a plate that exists and stands still
  const core = (await page.locator('#core').boundingBox())!, cx = core.x + core.width / 2;
  const drag = async (id: string, to: { x: number; y: number }) => {
    const from = await centre(id);
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up();
  };
  // a to the left of the circle
  await drag(a, { x: cx - 250, y: core.y + core.height / 2 });
  await expect.poll(async () => (await list(page, ws)).map((p: any) => [p.id, p.side])).toEqual([[b, 'right'], [c, 'right'], [a, 'left']]);
  expect(await sentTo(ws, 'arbiter')).toEqual([]); // a drag is not a click
  // c above b on the right side
  const top = await centre(b);
  await drag(c, { x: top.x, y: top.y - 20 });
  await expect.poll(async () => (await list(page, ws)).map((p: any) => p.id)).toEqual([c, b, a]);
  await expect.poll(async () => { const m = await slots(page); return m[c][1] < m[b][1]; }).toBe(true);
  const placed = await slots(page);
  await page.reload();
  await arbiter(page);
  // the fresh page must re-fetch its pins before the orbit can build the sats; on a starved host
  // (other branches gate-running in parallel) that roundtrip can outlast the 5 s expect default
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(3, { timeout: 60_000 });
  expect(await slots(page)).toEqual(placed);
  expect((await list(page, ws)).map((p: any) => [p.id, p.side])).toEqual([[c, 'right'], [b, 'right'], [a, 'left']]);
  await page.locator(`#orbit .sat[data-pin="${b}"]`).click();
  await expect.poll(() => sentTo(ws, 'arbiter')).toEqual(['say b']);
});

test('the click after a drag is swallowed also when it comes after a zero-delay timer of the release has run', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const a = await add(page, ws, 'say a', 'aa'), b = await add(page, ws, 'say b', 'bb');
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(2, { timeout: 60_000 }); // the pins re-fetch of the reloaded page, as above
  const l = page.locator(`#orbit .sat[data-pin="${a}"] .plate`); let prev = ''; let r = null as Awaited<ReturnType<typeof l.boundingBox>>;
  await expect.poll(async () => { r = await l.boundingBox(); const cur = JSON.stringify(r); const same = r !== null && cur === prev; prev = cur; return same; }, { intervals: [150] }).toBe(true); // the plate exists and stands still
  const from = { x: r!.x + r!.width / 2, y: r!.y + r!.height / 2 };
  const core = (await page.locator('#core').boundingBox())!, to = { x: core.x + core.width / 2 - 250, y: core.y + core.height / 2 };
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect(page.locator('#orbit .sat.dragging')).toHaveCount(1);
  const held = (await page.locator('#orbit .sat.dragging').elementHandle())!;
  // The browser decides when the click follows the release: release here, let a zero-delay timer run, then click the tag
  await page.evaluate(async ({ id, to }) => {
    const sat = () => document.querySelector(`#orbit .sat[data-pin="${id}"]`)!;
    sat().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: to.x, clientY: to.y, pointerId: 1 }));
    await new Promise((r) => setTimeout(r, 0));
    sat().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  }, { id: a, to });
  await expect.poll(async () => (await list(page, ws)).map((p) => [p.id, p.side])).toEqual([[b, 'right'], [a, 'left']]);
  // The synthetic release does not end the real pointer's capture: while the dragged tag is still in the page, the real release would click it
  await expect.poll(() => held.evaluate((e) => e.isConnected)).toBe(false);
  await page.mouse.up(); // the real button: its click lands on no tag, the dragged one was rebuilt
  await page.locator(`#orbit .sat[data-pin="${b}"]`).click(); // the next real click is not swallowed
  await expect.poll(() => sentTo(ws, 'arbiter')).toEqual(['say b']);
});

test('a drop on its own place changes nothing, Escape cancels a drag, and a release outside the map does not move a tag', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const a = await add(page, ws, 'say a', 'aa'), b = await add(page, ws, 'say b', 'bb');
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(2, { timeout: 60_000 }); // the pins re-fetch of the reloaded page, as above
  const centre = async (id: string) => { const l = page.locator(`#orbit .sat[data-pin="${id}"] .plate`); let prev = ''; let r = null as Awaited<ReturnType<typeof l.boundingBox>>; await expect.poll(async () => { r = await l.boundingBox(); const cur = JSON.stringify(r); const same = r !== null && cur === prev; prev = cur; return same; }, { intervals: [150] }).toBe(true); return { x: r!.x + r!.width / 2, y: r!.y + r!.height / 2 }; }; // the orbit is rebuilt and the circles settle after a drop: wait for a plate that exists and stands still
  const order = async () => (await list(page, ws)).map((p: any) => [p.id, p.side]);
  const before = await order();
  const reorders: string[] = [];
  page.on('request', (r) => { if (r.url().endsWith('/api/pins/reorder')) reorders.push(r.postData() ?? ''); });
  const from = await centre(a);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); // a drop where it started
  await page.mouse.move(from.x + 30, from.y + 2, { steps: 4 }); await page.mouse.move(from.x, from.y, { steps: 4 }); await page.mouse.up();
  expect(reorders).toEqual([]);
  expect(await order()).toEqual(before);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); // Escape in the middle of a drag to the other side
  await page.mouse.move(from.x - 500, from.y, { steps: 6 });
  await expect(page.locator('#orbit .sat.dragging')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#orbit .sat.dragging')).toHaveCount(0);
  await page.mouse.up();
  expect(reorders).toEqual([]);
  expect(await order()).toEqual(before);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); // released outside the map
  await page.mouse.move(from.x - 500, from.y, { steps: 6 }); await page.mouse.move(-30, 300, { steps: 6 }); await page.mouse.up();
  await expect(page.locator('#orbit .sat.dragging')).toHaveCount(0);
  expect(reorders).toEqual([]);
  expect(await order()).toEqual(before);
  expect(await sentTo(ws, 'arbiter')).toEqual([]);
  await page.locator(`#orbit .sat[data-pin="${b}"]`).click(); // the orbit still redraws and works after all that
  await expect.poll(() => sentTo(ws, 'arbiter')).toEqual(['say b']);
});

test('a new pin joins the side the + PIN tag was shown on; the menu moves a pin to the other side', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const a = await add(page, ws, 'say a', 'aa'), b = await add(page, ws, 'say b', 'bb');
  expect((await post(page, '/api/pins/reorder', { ws, ids: [a, b], sides: { [a]: 'right', [b]: 'left' } })).ok()).toBe(true); // the last pin is on the left: so is + PIN
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(2, { timeout: 60_000 }); // the pins re-fetch of the reloaded page, as above
  await (await addTag(page)).click();
  await page.fill('#pinText', 'say c');
  await page.fill('#pinLabel', 'cc');
  await page.locator('#pinDlg button[value=ok]').click();
  await expect.poll(async () => (await list(page, ws)).map((p: any) => [p.label, p.side])).toEqual([['aa', 'right'], ['bb', 'left'], ['cc', 'left']]);
  await tag(page, 'aa').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to the left side' }).click();
  await expect.poll(async () => (await list(page, ws)).map((p: any) => [p.label, p.side])).toEqual([['bb', 'left'], ['cc', 'left'], ['aa', 'left']]);
});

test('at the limit of 12 pins no + PIN tag appears on hover or focus', async ({ page }) => {
  const { ws } = await openArbiter(page);
  for (let i = 0; i < 12; i++) await add(page, ws, `say p${i}`, `pin ${i}`);
  expect((await (await page.request.get(`/api/pins?ws=${ws}`)).json()).max).toBe(12);
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(12, { timeout: 60_000 });
  await page.locator('#orbit .zone-bg').first().hover({ position: { x: 2, y: 2 } });
  await page.keyboard.press('Shift');
  await tag(page, 'pin 3').focus();
  await expect(page.locator('#orbit .sat.add')).toHaveCount(0);
  expect((await post(page, '/api/pins/add', { ws, text: 'x' })).status()).toBe(400); // the server refuses a 13th with a message
});

test('in a 400px window the view settles and does not keep zooming out after the pins change', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 700 });
  const { ws } = await openArbiter(page);
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) ids.push(await add(page, ws, `say p${i}`, `pin number ${i}`));
  await post(page, '/api/pins/reorder', { ws, ids, sides: Object.fromEntries(ids.map((id, i) => [id, i % 2 ? 'left' : 'right'])) });
  await page.reload();
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(8, { timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
  const view = () => page.evaluate(() => document.getElementById('view')!.getAttribute('viewBox')!.split(' ').map(Number));
  let prev = await view();
  await expect.poll(async () => { const now = await view(); const ok = now.every((n, i) => Math.abs(n - prev[i]) < 0.5); prev = now; return ok; }, { intervals: [200] }).toBe(true);
  expect(prev[2]).toBeLessThan(1600); // not the 2780 the old feedback reached; the user zooms out by hand if they want more
});

test('the keyboard focus stays on a tag after it is activated or moved, and pressing a tag closes an open menu', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('kf');
  await add(page, ws, `say ${word}a`, `a${word}`); await add(page, ws, `say ${word}b`, `b${word}`);
  await page.reload();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  await page.mouse.move(2, 2); // the pointer is out of the zones: only the focus can light a side
  await expect(tag(page, `a${word}`)).toBeVisible({ timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
  await tag(page, `a${word}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#orbit .sat.sent')).toHaveCount(1);
  await expect.poll(focused).toContain(`A${word}`.toUpperCase());
  await expect(tag(page, `a${word}`)).toHaveCSS('opacity', '1'); // keyboard focus on the rebuilt tag keeps its side lit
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
    const r = await page.request.post(`/api/pins/${path}`, { headers: { origin: 'http://evil.example' }, data: { text: 'x', id: 'x', ids: [] } });
    expect(r.status()).toBe(403);
  }
  const { ws } = await openArbiter(page);
  expect((await post(page, '/api/pins/update', { ws, id: 'pin-none', text: 'x' })).status()).toBe(404);
  expect((await post(page, '/api/pins/add', { ws, text: ' ' })).status()).toBe(400);
  expect((await post(page, '/api/pins/add', { ws, text: 'x'.repeat(4001) })).status()).toBe(400);
  expect((await post(page, '/api/pins/add', { ws, text: 'x', label: 'l'.repeat(41) })).status()).toBe(400);
  expect((await post(page, '/api/pins/add', { ws, text: 'x'.repeat(2_000_000) })).status()).toBe(413); // a body over the cap is not buffered
  expect((await post(page, '/api/pins/add', { ws: 'no-such-ws', text: 'x' })).status()).toBe(404);
  expect((await page.request.get('/api/pins?ws=no-such-ws')).status()).toBe(404);
});

test('a list holds 12 pins: the 13th is refused with a message and 12 tags fit in the view', async ({ page }) => {
  const { ws } = await openArbiter(page);
  for (let i = 0; i < 12; i++) await add(page, ws, `say p${i}`, `pin number ${i}`);
  expect((await post(page, '/api/pins/add', { ws, text: 'x' })).status()).toBe(400);
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(12, { timeout: 60_000 });
  const r = await post(page, '/api/pins/add', { ws, text: 'one too many' }); // the tag is gone at the limit, so only a direct request gets here: refused with a message
  expect(r.status()).toBe(400);
  expect(await r.text()).toContain('at most 12 pins');
  expect(await list(page, ws)).toHaveLength(12);
});

test('12 pins with the chat open at 1024x640 stay inside the window and clear of the chat panel', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  const { ws } = await openArbiter(page);
  for (let i = 0; i < 12; i++) await add(page, ws, `say p${i}`, `pin number ${i} long`);
  await page.reload();
  await arbiter(page);
  await expect(page.locator('#orbit .sat')).toHaveCount(12, { timeout: 60_000 }); // no + PIN tag at the limit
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
  await expect(tag(page, `mine${word}`)).toBeVisible({ timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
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
  await page.locator('#pinDlg button[value=ok]').click();
  await expect(tag(page, `shared${word}`)).toBeVisible();
  await open(page, a.name);
  await expect(tag(page, `shared${word}`)).toBeVisible();
});

test('panning the map does not place the tags again, zooming scales the orbit with the view without placing them again', async ({ page }) => {
  const word = uniq('pp'), a = await openArbiter(page);
  await add(page, a.ws, 'say pan', `pan${word}`);
  await page.reload();
  await expect(tag(page, `pan${word}`)).toBeVisible({ timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
  // a render replaces the children of #orbit: a mark on a tag survives only while no render ran
  const kept = () => page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r((document.querySelector('#orbit .sat') as any)?.mark === 1), 50)))));
  const mark = () => page.evaluate(() => { (document.querySelector('#orbit .sat') as any).mark = 1; });
  await expect.poll(async () => { await mark(); return kept(); }, { intervals: [100] }).toBe(true); // late renders of the page load are over
  const vbox = () => page.evaluate(() => document.getElementById('view')!.getAttribute('viewBox'));
  const box = (await page.locator('#view').boundingBox())!;
  const spot = { x: box.x + box.width - 30, y: box.y + box.height - 30 }; // empty map: no circle, tag or panel
  const v0 = await vbox();
  const orbitW = () => page.evaluate(() => document.getElementById('orbit')!.getBoundingClientRect().width);
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x - 40, spot.y - 30, { steps: 5 });
  await page.mouse.up();
  expect(await vbox()).not.toBe(v0); // the map did pan
  expect(await kept()).toBe(true);
  const w0 = await orbitW();
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await orbitW()) !== w0).toBe(true); // the orbit zooms with the view like the circles
  expect(await kept()).toBe(true); // ... without a new layout
});

test('the side of a tag stays lit while its context menu is open, also through a rebuild, and dims on every way the menu closes', async ({ page }) => {
  const { ws } = await openArbiter(page);
  const word = uniq('w');
  const a = await add(page, ws, 'say a', `ra${word}`), b = await add(page, ws, 'say b', `lb${word}`);
  expect((await post(page, '/api/pins/reorder', { ws, ids: [a, b], sides: { [a]: 'right', [b]: 'left' } })).ok()).toBe(true);
  await page.reload();
  await arbiter(page);
  const ta = tag(page, `ra${word}`), tb = tag(page, `lb${word}`);
  const lit = async (t: Locator, opacity: string) => { await settled(t); await expect(t).toHaveCSS('opacity', opacity); };
  await expect(ta).toHaveCount(1, { timeout: 60_000 }); // the re-fetch of the reloaded page, slow on a starved host
  await page.mouse.move(2, 2);
  await lit(ta, '0.4');
  await ta.click({ button: 'right' });
  await expect(page.locator('#menu.open')).toHaveCount(1);
  await page.locator('#menu').hover(); // the pointer leaves the side for the menu
  await lit(ta, '1'); // the side stays lit ...
  await lit(tb, '0.4'); // ... and only that side
  await add(page, ws, 'say c', `rc${word}`);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // reloads the pins: the orbit is rebuilt with the menu open
  await expect(page.locator('#orbit .sat:not(.add)')).toHaveCount(3);
  await expect(page.locator('#menu.open')).toHaveCount(1);
  await lit(ta, '1'); // the rebuilt side is lit too
  await page.keyboard.press('Escape');
  await expect(page.locator('#menu.open')).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur()); // Escape gives the focus back to the tag (keyboard focus lights its side by design): only the menu's own highlight is under test
  await page.mouse.move(2, 2);
  await lit(ta, '0.4'); // Escape: not stuck
  await ta.click({ button: 'right' });
  await tb.click({ button: 'right' }); // the menu of another pin replaces it
  await page.locator('#menu').hover();
  await lit(tb, '1');
  await lit(ta, '0.4');
  await page.mouse.click(2, 2); // a click outside closes it
  await expect(page.locator('#menu.open')).toHaveCount(0);
  await lit(tb, '0.4');
  await tb.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to the right side' }).click(); // an item closes it
  await expect.poll(async () => (await list(page, ws)).find((p) => p.id === b)?.side).toBe('right');
  await page.mouse.move(2, 2);
  await lit(tb, '0.4');
});
