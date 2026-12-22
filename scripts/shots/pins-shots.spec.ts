// The docs shot of the pins orbit (USAGE.md "Pins"): three tags around the Jarvis circle, the Status
// pin caught in the 700 ms sent flash right after its click. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4746 npm run shots:pins
import { join } from 'node:path';
import { test, expect, createWs, open, post, uniq, tmp } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4746 npm run shots:pins');

test('pins.png: three pins on the orbit around Jarvis, the Status pin just sent @docs', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const name = uniq('shotpins'), ws = await createWs(page, name, { project: tmp('pins-project') }); // own project: its own pin list
  const add = (label: string, text: string, side: string) => post(page, '/api/pins/add', { ws, label, text, side });
  for (const [label, text, side] of [
    ['Status', 'say Status green, nothing burning', 'right'],
    ['Deploy', 'say Deploy the green build', 'right'],
    ['Logs', 'say Tail the service log', 'left'],
  ] as const) expect((await add(label, text, side)).ok()).toBe(true);
  await open(page, name);
  const tags = page.locator('#orbit .sat:not(.add)');
  await expect(tags).toHaveCount(3);
  await expect(page.locator('#orbit .orb-arc.hint')).toHaveCount(0); // the faint no-pins arc is gone
  const status = tags.filter({ hasText: 'Status' });
  await status.click(); // a click sends the pin to Jarvis and flashes the tag for 700 ms
  await expect(page.locator('#orbit .sat.sent')).toHaveCount(1);
  // The status bar of every app shot shows the same via line as status-bar.png
  await expect(page.locator('#via')).toHaveText('via Default squad (Anthropic login)');
  await page.screenshot({ path: join(dir!, 'pins.png') });
});
