// Playwright config for scripts/panel-shots.spec.ts: the e2e config (fake SDK, throwaway data dir) with one worker and one server.
import { defineConfig } from '@playwright/test';
import base from '../playwright.config.ts';

const server = (base.webServer as any[])[0];
export default defineConfig({ ...base, testDir: '.', testMatch: 'panel-shots.spec.ts', workers: 1, webServer: [{ ...server, cwd: import.meta.dirname + '/..' }] });
