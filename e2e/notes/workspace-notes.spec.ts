import { existsSync, readFileSync, readdirSync, lstatSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { test, expect, createWs, open, tab, tmp, uniq, post, say, events, DATA } from '../helpers.ts';

test.describe.configure({ mode: 'serial' });

const name = uniq('notes');
let id = '';

// The notes flow through the app's own CHANGE box (the tab-menu prompt shortcut is gone; the Workspace
// tab of the Workspace setup dialog is its UI home): the box opens with the current path prefilled,
// `path` replaces it, SAVE posts. A successful save closes the box (each test waits for that); the
// refusals below keep it open with the toast.
async function setNotes(page: import('@playwright/test').Page, path: string) {
  const w = (await (await page.request.get('/api/workspaces')).json()).workspaces.find((x: { id: string }) => x.id === id);
  await page.evaluate((ws) => (window as any).openNotesBox(ws), w);
  const box = page.locator('#notesBox');
  await expect(box).toBeVisible();
  await box.locator('#notesPath').fill(path);
  await box.locator('#notesSave').click();
}
const meta = async (page: import('@playwright/test').Page) =>
  (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: { id: string }) => w.id === id);

test('setting a new empty folder gives it its own .git directory', async ({ page }) => {
  id = await createWs(page, name);
  const dir = join(tmp('notes'), 'fresh');
  await open(page, name);
  await setNotes(page, dir);
  await expect(page.locator('#notesBox')).not.toBeVisible(); // the save closed the box
  await expect(tab(page, name)).toHaveAttribute('title', new RegExp(`notes ${dir}`));
  expect((await meta(page)).notes).toBe(dir);
  expect(lstatSync(join(dir, '.git')).isDirectory()).toBe(true);
  expect(existsSync(join(dir, '.git', 'HEAD'))).toBe(true);
});

test('changing the folder replaces it', async ({ page }) => {
  const dir = tmp('notes2');
  await open(page, name);
  await setNotes(page, dir);
  await expect(page.locator('#notesBox')).not.toBeVisible(); // the save closed the box
  await expect(tab(page, name)).toHaveAttribute('title', new RegExp(`notes ${dir}`));
  expect((await meta(page)).notes).toBe(dir);
  expect(lstatSync(join(dir, '.git')).isDirectory()).toBe(true);
});

for (const [label, bad] of [['home', homedir()], ['a folder above home', dirname(homedir())]] as const) {
  test(`${label} is refused with a toast and nothing is created`, async ({ page }) => {
    const before = { notes: (await meta(page)).notes, homeGit: existsSync(join(homedir(), '.git')), aboveGit: existsSync(join(dirname(homedir()), '.git')) };
    await open(page, name);
    await setNotes(page, bad);
    await expect(page.locator('#toast')).toContainText('notes failed');
    await expect(page.locator('#toast')).toContainText('must not be your home folder');
    expect({ notes: (await meta(page)).notes, homeGit: existsSync(join(homedir(), '.git')), aboveGit: existsSync(join(dirname(homedir()), '.git')) }).toEqual(before);
  });
}

test('the new workspace dialog refuses home too, and creates no workspace', async ({ page }) => {
  const before = (await (await page.request.get('/api/workspaces')).json()).workspaces.length;
  await page.goto('/');
  await page.locator('#tabs button[title="New workspace"]').click();
  await page.fill('#wsName', uniq('badnotes'));
  await page.fill('#wsNotes', homedir());
  await page.click('#newws button[value=ok]');
  await expect(page.locator('#toast')).toContainText('create failed');
  expect((await (await page.request.get('/api/workspaces')).json()).workspaces.length).toBe(before);
});

test('the API refuses home with 400', async ({ page }) => {
  const r = await post(page, '/api/workspaces/notes', { ws: id, notes: homedir() });
  expect(r.status()).toBe(400);
});

test('an empty answer clears the folder', async ({ page }) => {
  await open(page, name);
  await setNotes(page, ' ');
  await expect(page.locator('#notesBox')).not.toBeVisible(); // the save closed the box
  await expect.poll(async () => (await meta(page)).notes).toBeUndefined();
});

test('a new workspace with notes gets its own folder; one without notes creates none', async ({ page }) => {
  const notes = tmp('layout'), plain = tmp('layoutplain');
  const w = await createWs(page, uniq('lay'), { notes });
  const dir = join(notes, 'workspaces', w);
  expect(readFileSync(join(dir, 'status.md'), 'utf8')).toContain(`Workspace id: ${w}`);
  expect(readFileSync(join(dir, 'open-items.md'), 'utf8')).toContain('# Open items');
  expect(lstatSync(join(dir, 'journal')).isDirectory()).toBe(true);
  expect(readFileSync(join(notes, 'workspaces', 'index.md'), 'utf8')).toContain(`(${w}/status.md)`);
  expect(existsSync(join(notes, 'status.md'))).toBe(false);
  const n = await createWs(page, uniq('layno'), { project: plain });
  expect(n).toBeTruthy();
  expect(existsSync(join(plain, 'workspaces'))).toBe(false);
});

test('an existing workspace gets its folder and one notice, not again at the next session start', async ({ page }) => {
  const notes = tmp('layold');
  const w = await createWs(page, uniq('layold'), { notes });
  // As a workspace from before the layout: no folder, no marker, no session yet.
  rmSync(join(notes, 'workspaces', w), { recursive: true });
  const marker = join(DATA, 'workspaces', w, 'notes-layout-told');
  rmSync(marker, { force: true });
  const told = () => events(w).filter((e) => e.type === 'text' && e.text.includes('[notes layout changed]'));
  const results = () => events(w).filter((e) => e.type === 'result').length;
  expect((await say(page, w, 'echo')).ok()).toBe(true);
  await expect.poll(() => told().length).toBe(1);
  expect(told()[0].text).toContain(join(notes, 'workspaces', w));
  expect(existsSync(join(notes, 'workspaces', w, 'status.md'))).toBe(true);
  await expect.poll(() => existsSync(marker)).toBe(true); // written once the notice is delivered
  // Stop the arbiter: the next message starts a new session, which reads its options again.
  const r = results();
  expect((await post(page, '/api/stop', { ws: w, id: 'arbiter' })).ok()).toBe(true);
  expect((await say(page, w, 'option resume', 'echo')).ok()).toBe(true);
  await expect.poll(results).toBeGreaterThan(r);
  expect(events(w).some((e) => e.type === 'text' && /^resume=".+"/.test(e.text))).toBe(true); // a new query() that resumed the old session: options were read again
  expect(told()).toHaveLength(1);
});
