// Shared Playwright config for the live shots specs in scripts/shots/: drives a RUNNING Jarvis instance
// (SHOTS_BASE_URL, e.g. http://localhost:7777). Boots nothing, touches nothing on disk outside
// SHOTS_DIR, and reuses whatever instance is already up (no webServer at all, which is the strongest
// form of reuseExistingServer). Kept separate from scripts/shots/shots.config.ts on purpose: the base
// playwright.config.ts strips JARVIS_* env vars, makes throwaway XDG dirs and refuses port 7777 -
// all wrong for a live instance, which is allowed to be exactly there.
// Usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npx playwright test -c scripts/shots/live-shots.config.ts <area>-live-shots.spec.ts
import { defineConfig } from '@playwright/test';

if (!process.env.SHOTS_BASE_URL) throw new Error('live shots need SHOTS_BASE_URL, e.g. SHOTS_BASE_URL=http://localhost:7777');
export default defineConfig({
  testDir: '.',
  testMatch: '*-live-shots.spec.ts',
  workers: 1,
  expect: { timeout: 15_000 }, // a live instance answers slower than a throwaway one
  use: {
    baseURL: process.env.SHOTS_BASE_URL,
    actionTimeout: 10_000,
    browserName: 'chromium',
    launchOptions: {
      // headless Chromium hides scrollbars by default; the shots must paint them, like the isolated config
      ignoreDefaultArgs: ['--hide-scrollbars'],
    },
  },
});
