// Live shots of the composer guard fix of hatari/watcher-ui against a RUNNING Jarvis instance
// (SHOTS_BASE_URL): the double-click that lifts the "works for the parent" guard must not leave the
// native word-selection stuck in the message input - with it stuck (over the form when the field is
// empty), the first keystrokes after the unlock were swallowed until the user clicked once to clear
// the selection by hand. Read-only like the sibling agent-card-live-shots.spec.ts: selecting an
// agent and double-clicking the composer touch only this browser (the draft is a localStorage entry
// of the spec's own profile, never a server change); nothing is ever submitted. Run against a
// throwaway instance seeded with a sub-agent, never the real port 7777. Not part of `npm run e2e`.
// Usage: SHOTS_BASE_URL=http://localhost:7811 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts scripts/shots/composer-live-shots.spec.ts
// Every capture is preceded by DOM assertions of the state it names; states the live data does not
// hold are skipped with the reason, and the afterAll check fails the run unless every png written
// exists and is non-trivially sized. Standalone on purpose: importing e2e/helpers.ts would pull in
// playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all wrong for a
// live instance. Only '@playwright/test' and './live-shots-lib' are imported.
import { test, expect, type Page } from '@playwright/test';
import { needShotsDir, getJson, openLive, makeShots } from './live-shots-lib.ts';

const bk = makeShots('composer-guard');
needShotsDir();
test.afterAll(() => bk.done()); // every png written exists and is non-trivially sized; the mapping lands in manifest-live.json
// One running instance, one browser: the tests never race each other's composer.
test.describe.configure({ mode: 'serial' });

// The first workspace of the live data whose graph holds an agent besides the arbiter, opened, with
// that agent's id; with none of them holding one the case is skipped, like the sibling specs.
const wsWithAgent = async (page: Page) => {
  for (const w of (await getJson(page, '/api/workspaces')).workspaces) {
    await openLive(page, w.id);
    const id = await page.evaluate(() => [...(window as any).agents.keys()].find((id) => id !== 'arbiter'));
    if (id) return id;
  }
  return undefined;
};

// ---- the guard lifted by a double-click: the input unlocks, the stale native selection is gone and
// the first keystroke lands in the field, no clearing click needed. The png shows the unlocked
// composer with the typed character, the state a user-reported bug made impossible.
test('the double-click that lifts the guard leaves no stuck selection and typing works at once', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const id = await wsWithAgent(page);
  test.skip(!id, 'no workspace holds an agent besides the arbiter: the guard state is not held by the live data');
  await page.evaluate((id) => (window as any).select(id), id);
  const input = page.locator('#dinput');
  await expect(input).toHaveAttribute('readonly', ''); // the guard: writing to a sub-agent needs the double-click
  await expect(input).toHaveAttribute('placeholder', /double-click to write anyway/);
  await input.dblclick();
  await expect(input).not.toHaveAttribute('readonly', '');
  await expect(input).toHaveAttribute('placeholder', /Message .* directly/);
  // No word-selection left stuck: the field's own selection is a bare caret.
  const sel = await input.evaluate((t) => ({ start: (t as HTMLTextAreaElement).selectionStart, end: (t as HTMLTextAreaElement).selectionEnd }));
  expect(sel.start, 'the caret is a bare point, nothing is selected').toBe(sel.end);
  // The keystroke lands (the bug swallowed it until a click cleared the stale selection).
  await page.keyboard.type('x');
  await expect(input).toHaveValue('x');
  await bk.shoot(page, 'chat-compose-unlocked', page.locator('#direct'));
  await input.evaluate((t) => { (t as HTMLTextAreaElement).value = ''; t.dispatchEvent(new Event('input')); }); // leave no draft behind: pure browser state
});
