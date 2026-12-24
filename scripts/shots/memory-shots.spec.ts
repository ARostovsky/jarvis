// Screenshots of the global memory promote approval: the promote as a pane of the ask dialog (title,
// summary, proposing workspace, the staged file, Approve still off until the file is shown).
// Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4761 npm run shots:memory
// Every capture is preceded by DOM assertions of the state it names; the staged promote is driven through
// the fake SDK (the callTool helper), like the e2e memory spec, and cleaned up in afterEach.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, callTool, uniq, DATA, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4761 npm run shots:memory');
test.use({ viewport: { width: 1400, height: 1000 } });

// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered
// frame (the shot() of scripts/shots/ux-shots.spec.ts).
const shot = async (page: Page, name: string) => {
  await page.mouse.move(1, 1); // park the mouse: no hovered row or button in the shot
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await page.locator('#askDlg').screenshot({ path: join(dir!, `${name}.png`) });
};

let made = { id: '', name: '' };
test.afterEach(async ({ page }) => {
  // Leave nothing staged for the next run on the shared server: reject what is still pending, archive the workspace.
  const r = await page.request.get('/api/memory-promotes').then((x) => x.ok() ? x.json() : null, () => null).catch(() => null) as { proposals?: { name: string; hash: string }[] } | null;
  for (const p of r?.proposals ?? []) await post(page, '/api/memory-promotes/reject', { name: p.name, hash: p.hash }).catch(() => {});
  if (made.id) {
    await post(page, '/api/workspaces/archive', { ws: made.id }).catch(() => {});
    await post(page, '/api/workspaces/archived/delete', { id: made.id, name: made.name }).catch(() => {});
    made = { id: '', name: '' };
  }
  await page.keyboard.press('Escape'); // close a dialog or menu a failed test left open
});

test('memory-promote-pane.png: the staged global promote waiting for approval @docs', async ({ page }) => {
  const name = uniq('shotmem');
  made = { id: await createWs(page, name), name };
  await open(page, name);
  const promote = uniq('rule');
  const src = join(DATA, 'workspaces', made.id, 'promote-src.md');
  writeFileSync(src, `# ${promote} rule\n\nDurable rule promoted from this workspace.\n\n- applies to every workspace\n- approved once, shared everywhere\n`);
  await callTool(page, made.id, 'memory_promote', { file: src, to: 'global', name: `${promote}.md`, summary: `${promote} rule, shared by every workspace` });

  // State 1: the promote as the pane of the ask dialog (a live promote opens it), the staged file
  // loaded, Approve enabled. The pill in the corner carries the amber promote tint.
  const pane = page.locator(`#askPanes .ask-pane[data-memory-promote="${promote}.md"]`);
  await expect(page.locator('#askDlg')).toBeVisible();
  await expect(page.locator('#askPill')).toHaveClass(/promote/);
  await expect(pane).toBeVisible();
  await expect(pane).toContainText(`Global memory: ${promote}.md`);
  await expect(pane).toContainText(`${promote} rule, shared by every workspace`);
  await expect(pane).toContainText(`From workspace ${name}`);
  await expect(pane.locator('pre')).toContainText('Durable rule promoted from this workspace.');
  await expect(pane.getByRole('button', { name: 'Approve' })).toBeEnabled();
  await shot(page, 'memory-promote-pane');
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json.
const SHOTS = ['memory-promote-pane'];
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
