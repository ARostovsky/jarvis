// Shared Playwright config for every shots spec in scripts/shots/: the e2e config (fake SDK, throwaway
// data dir) with one worker and one server. An alias picks its area by CLI file filter, so two
// invocations never share a server; E2E_PORT picks the port. Not part of `npm run e2e` (its config
// keeps testDir 'e2e'). Usage: SHOTS_DIR=<folder> E2E_PORT=4741 npx playwright test -c scripts/shots/shots.config.ts <area>-shots.spec.ts
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import base from '../../playwright.config.ts';

// The shots server gets its own CLI config dir, like its data and config homes: the skills catalog
// (the squad dialog's Skills tab, the role form's Skills picker) enumerates the real ~/.claude of
// the machine without it, so a shot would list the local user's own skills. The specs seed this dir.
const server0: any = (base.webServer as any[])[0];
export const CLAUDE_HOME = join(tmpdir(), `jarvis-shots-claude-${server0.env.PORT}`);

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
  webServer: [{ ...server0, cwd: import.meta.dirname + '/../..',
    // The docs shots tell a story of one generic gateway and the plain Anthropic login: every live
    // fake-SDK session reports its model (the id the node subtitle prints), so no "fake" model id
    // ever lands in a screenshot. The default is the paid desk model the priced specs tell, the
    // product's own default pair; the free specs (panels, telegram) seed their sessions on the GLM
    // class through scene.ts's per-session model files. The e2e suite keeps the plain default.
    env: { ...server0.env, CLAUDE_CONFIG_DIR: CLAUDE_HOME, JARVIS_FAKE_SDK_MODEL: 'claude-sonnet-5-6' } }],
};
// Without SHOTS_DIR every test skips, so no server may boot either.
if (!process.env.SHOTS_DIR) delete cfg.webServer;
export default defineConfig(cfg);
