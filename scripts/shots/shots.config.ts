// Shared Playwright config for every shots spec in scripts/shots/: the e2e config (fake SDK, throwaway
// data dir) with one worker and one server. An alias picks its area by CLI file filter, so two
// invocations never share a server; E2E_PORT picks the port. Not part of `npm run e2e` (its config
// keeps testDir 'e2e'). Usage: SHOTS_DIR=<folder> E2E_PORT=4741 npx playwright test -c scripts/shots/shots.config.ts <area>-shots.spec.ts
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config.ts';

const cfg: any = {
  ...base,
  testDir: '.',
  testMatch: '*-shots.spec.ts',
  workers: 1,
  use: {
    ...(base.use as any),
    // headless Chromium hides scrollbars by default; the shots must paint them (a visible thumb is a
    // fix's proof, and the state pngs show scrollbars where a box scrolls)
    launchOptions: { ...((base.use as any)?.launchOptions ?? {}), ignoreDefaultArgs: ['--hide-scrollbars'] },
  },
  webServer: [{ ...(base.webServer as any[])[0], cwd: import.meta.dirname + '/../..',
    // The docs shots tell a story of one generic gateway: every live fake-SDK session reports its model
    // (the id the node subtitle prints), so no "fake" model id ever lands in a screenshot. The default is
    // the paid anthropic-class model the priced specs tell; the free specs (panels, telegram) seed their
    // sessions on the qwen class through scene.ts's per-session model files. The e2e suite keeps the
    // plain default.
    env: { ...((base.webServer as any[])[0] as any).env, JARVIS_FAKE_SDK_MODEL: 'claude-sonnet-5-5' } }],
};
// Without SHOTS_DIR every test skips, so no server may boot either.
if (!process.env.SHOTS_DIR) delete cfg.webServer;
export default defineConfig(cfg);
