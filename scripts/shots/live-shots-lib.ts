// Shared helpers for the live shots specs of scripts/shots/ (the specs named *-live-shots.spec.ts, run by
// scripts/shots/live-shots.config.ts against a RUNNING Jarvis instance). Strictly read-only like the
// sibling metrics-dialog-live-shots.spec.ts: only what a viewer does - navigate, select rows and
// view tabs, scroll, open and close dialogs. Standalone on purpose: importing e2e/helpers.ts would
// pull in playwright.config.ts, which strips JARVIS_* env vars and makes throwaway XDG dirs - all
// wrong for a live instance, whose env and data are the user's real ones. Only '@playwright/test'
// and node builtins are imported.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

export const dir = process.env.SHOTS_DIR;
// Every live spec skips itself the same way when the outdir is not given.
export const needShotsDir = () => test.skip(!dir, 'usage: SHOTS_BASE_URL=http://localhost:7777 SHOTS_DIR=<folder> npm run shots:ui-live');

// The live data, read-only: what the states are is decided by it, not by the specs.
export const getJson = async (page: Page, path: string): Promise<any> => (await (await page.request.get(path))).json();

// Opens the page on a real workspace and waits for its event log to replay: the event stream is what
// makes the app live. Returns the workspace object, which the open*() functions of the app take.
export const openLive = async (page: Page, wsId: string) => {
  const w = (await getJson(page, '/api/workspaces')).workspaces.find((x: any) => x.id === wsId);
  await page.goto('/');
  const t = page.locator('#tabs button').filter({ has: page.locator('.tn', { hasText: new RegExp(`^${w.name}$`) }) });
  await t.click();
  await expect(t).toContainClass('active'); // a tab at >= 80% of its cost ceiling also carries hasc
  await page.waitForFunction('es.readyState === 1 && !replaying', undefined, { timeout: 120_000 });
  return w;
};

// One shots book per spec: shoot() names every png live-<state>.png (the state name carries the UI
// prefix, for example 'runners-global'), done() is the afterAll self-check - every png written
// exists and is non-trivially sized, and the state -> png mapping is merged into manifest-live.json
// (live specs run serially on one worker, so the merge never races; a spec whose real data held no
// state writes nothing and does not fail the run, its tests skipped instead).
export const makeShots = (spec: string) => {
  const shots: string[] = [];
  return {
    shoot: async (page: Page, state: string, target?: Locator) => {
      if (dir) mkdirSync(dir, { recursive: true });
      shots.push(state);
      await (target ?? page).screenshot({ path: join(dir!, `live-${state}.png`) });
    },
    done: () => {
      if (!dir) return;
      for (const s of shots) {
        const f = join(dir, `live-${s}.png`);
        const size = statSync(f).size; // a missing png fails the run here
        expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
        console.log(`${s} -> ${f} (${size} bytes)`);
      }
      if (!shots.length) console.log(`${spec}: the real data held none of the states this spec captures`);
      const mf = join(dir, 'manifest-live.json');
      let map: Record<string, string> = {};
      if (existsSync(mf)) {
        try {
          map = JSON.parse(readFileSync(mf, 'utf8'));
        } catch {
          map = {};
        }
      }
      for (const s of shots) map[s] = join(dir, `live-${s}.png`);
      writeFileSync(mf, `${JSON.stringify(map, null, 2)}\n`);
    },
  };
};
