import { test, expect, createWs, open, uniq, say, events } from '../helpers.ts';

test('streamed text grows in the log, then the final message replaces it once', async ({ page }) => {
  const name = uniq('stream');
  const id = await createWs(page, name);
  await open(page, name);
  // Every text the streamed line shows, in order: polling from the test could miss a step.
  await page.evaluate(() => {
    const seen: string[] = ((window as any).seen = []);
    new MutationObserver(() => {
      const t = document.querySelector('#log .live')?.textContent;
      if (t && seen.at(-1) !== t) seen.push(t);
    }).observe(document.querySelector('#log')!, { childList: true, subtree: true, characterData: true });
  });
  await say(page, id, 'option includePartialMessages\npace 200\nsay one two three');
  await expect(page.locator('#log div:not(.user)').filter({ hasText: /^includePartialMessages=true$/ })).toBeVisible();
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
  await expect(page.locator('#log .live')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).seen)).toEqual(['includePartialMessages=true', 'one', 'one two', 'one two three']);
  await expect(page.locator('#log div:not(.user)').filter({ hasText: /one two/ })).toHaveText(['one two three']);
  // Deltas are live-only: the log keeps the final text.
  expect(events(id).filter((e) => e.type === 'delta')).toEqual([]);
  await page.reload();
  await expect(page.locator('#log div:not(.user)').filter({ hasText: /one two/ })).toHaveText(['one two three']);
});

// The follow-race regression: the per-frame follow (log.js followLog) decides "is the user at the
// bottom" when the frame's first stream event arrives, but writes the scroll in a rAF before the
// frame's paint. A scroll that lands between the decision and the paint (the CI flake: the test,
// like a user, scrolled up right as a burst arrived on a busy machine whose frames ran late) must
// win over the decision: a follow decided before a user scroll never fires after it. The follow
// itself must keep working when no scroll lands in between.
test('a follow decided before a user scroll never fires after it, and a plain follow still tracks the bottom', async ({ page }) => {
  const name = uniq('follow');
  const id = await createWs(page, name);
  await open(page, name);
  await page.evaluate(async () => {
    const mod = '/js/log.js'; // a non-literal specifier: tsc must not resolve the page's own URL
    const { appendLog } = await import(mod);
    for (let i = 0; i < 30; i++) appendLog('notice', `filler line ${i} ${'x'.repeat(120)}`); // a log tall enough to scroll
  });
  const moved = await page.evaluate(async () => {
    const mod = '/js/log.js';
    const { followLog } = await import(mod);
    const box = document.querySelector<HTMLElement>('#log')!;
    box.scrollTop = box.scrollHeight; // the user at the bottom
    followLog(); // the frame decides "follow"; its rAF is pending
    box.scrollTop = 120; // the user scrolls up before the paint
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); // let the pending follow's frame run
    return box.scrollTop;
  });
  expect(moved).toBe(120); // the stale follow never fired: the user's scroll survived
  const held = await page.evaluate(async () => {
    const mod = '/js/log.js';
    const { appendLog } = await import(mod);
    const box = document.querySelector<HTMLElement>('#log')!;
    box.scrollTop = 120; // scrolled up: no follow may fire
    appendLog('notice', 'a line while the user reads above');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const afterUser = box.scrollTop;
    box.scrollTop = box.scrollHeight; // back at the bottom
    appendLog('notice', 'one more line'); // the decision and the append share one frame, no scroll in between
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { afterUser, at: box.scrollTop, max: box.scrollHeight - box.clientHeight };
  });
  expect(held.afterUser).toBe(120); // scrolled up: the append did not drag the log down
  expect(held.at).toBe(held.max); // at the bottom: the append followed to the new bottom
});
