import { defineConfig } from '@playwright/test';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

// The runner starts from a clean slate: a JARVIS_* flag in the caller's shell must not reach the servers or specs (workers inherit the cleaned env; JARVIS_TMP_ROOT is the one value a caller may preset).
if (!process.env.TEST_PARALLEL_INDEX) for (const k of Object.keys(process.env)) if (k.startsWith('JARVIS_') && k !== 'JARVIS_TMP_ROOT') delete process.env[k];

// One root for everything a run creates in the temp dir (data dirs, runner sources, spec folders): workers and servers inherit TMPDIR, and the runner removes the root when it exits, pass or fail. A killed run leaves one dir that the server sweep (src/server/tmpguard.ts) removes after a day.
if (!process.env.JARVIS_TMP_ROOT) {
  process.env.JARVIS_TMP_ROOT = mkdtempSync(join(tmpdir(), 'jarvis-tmp-e2e-'));
  const root = process.env.JARVIS_TMP_ROOT;
  process.on('exit', () => rmSync(root, { recursive: true, force: true }));
}
process.env.TMPDIR = process.env.JARVIS_TMP_ROOT;
process.env.JARVIS_TMPGUARD = '0'; // test servers never sweep the real /tmp
process.env.JARVIS_SEED_COLLECTORS = '0'; // no spec-spawned server seeds the bundled host-metrics collector; the seed spec turns it on itself

// Every worker owns a server (port BASE + STRIDE * worker index) and a data dir, so specs running in parallel never see each other's state.
// Some specs also start extra servers at the worker's port + OFFSETS (resume and voice 1000-1005, role-based spawn 1006, logists 1007, squad-cost 1008, api-routes and squads-config 1009, view-groups 1050, arbiter-reset 1100, pipeline 1300, pipeline-controls 1500, format-version 1600, runners-config 1900, runners-daemon 1901, notes-claim-race 1800, pipeline-arbiter 1700, turn-end 1400, health 2000, squads 1200, squad-ui 1221, logist-always 1235, soft-restart 1242, debug-logs 2100, idle-ttl 2200, host-metrics seed 2300, login-catalog 2400, empty 2500, conflicts-idle 2600).
// No port is used twice: two ports clash only if two offsets differ by STRIDE times the distance between two workers. 17 is the smallest stride where that never happens for up to 12 workers (two offsets differ by 100, so stride 10 clashes from 11 workers on; by 96, so stride 12 clashes from 9 on; the check below proves it instead of trusting this comment).
const BASE = Number(process.env.E2E_PORT || 7798);
const STRIDE = 17;
const OFFSETS = [0, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1050, 1100, 1200, 1221, 1235, 1242, 1300, 1400, 1500, 1600, 1700, 1800, 1900, 1901, 2000, 2100, 2200, 2300, 2400, 2500, 2600];
// A 2 vCPU CI runner gets 2 workers; every other run gets 12 (each worker is a browser plus a server).
const WORKERS = Number(process.env.E2E_WORKERS || (process.env.CI ? 2 : 12));
if (!Number.isInteger(WORKERS) || WORKERS < 1 || WORKERS > 12) throw new Error(`bad E2E_WORKERS (1-12): ${process.env.E2E_WORKERS}`);
const MAX_BASE = 65535 - Math.max(...OFFSETS) - STRIDE * (WORKERS - 1);
if (!Number.isInteger(BASE) || BASE < 1 || BASE > MAX_BASE) throw new Error(`bad E2E_PORT (1-${MAX_BASE} for ${WORKERS} workers): ${process.env.E2E_PORT}`);
// 7777 is the real Jarvis: no test server may ever bind it. The set also catches a stride that makes two workers share an offset port.
const ports = new Set<number>();
for (let i = 0; i < WORKERS; i++) for (const o of OFFSETS) {
  const port = BASE + STRIDE * i + o;
  if (port === 7777) throw new Error(`E2E_PORT ${BASE} with ${WORKERS} workers would use port 7777, which is the real Jarvis; pick another base`);
  if (ports.has(port)) throw new Error(`E2E_PORT ${BASE} with ${WORKERS} workers and stride ${STRIDE} would use port ${port} twice; pick another stride`);
  ports.add(port);
}

// Playwright sets TEST_PARALLEL_INDEX in each worker process, which loads this file again; the runner itself has none.
const index = Number(process.env.TEST_PARALLEL_INDEX || 0);
if (index >= WORKERS) throw new Error(`worker ${index} has no server: only ${WORKERS} are started; raise E2E_WORKERS (max 12) instead of passing a larger --workers`);
export const PORT = BASE + STRIDE * index;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const DATA_HOME = join(tmpdir(), `jarvis-e2e-data-${PORT}`);
// The open stub (e2e/fake-open.sh) appends the paths it gets here; the real xdg-open never runs in tests.
export const OPEN_LOG = join(tmpdir(), `jarvis-e2e-open-${PORT}.log`);
// Where the runner-source specs install copies of e2e/fake-runner-source (outside the data folder, as the location rules need); one per worker like the data dir.
// connections.json lives under XDG_CONFIG_HOME/jarvis; one config home per worker, never the real ~/.config.
export const CONFIG_HOME = join(tmpdir(), `jarvis-e2e-config-${PORT}`);
export const RUNNER_SOURCES_DIR = join(tmpdir(), `jarvis-e2e-runner-sources-${PORT}`);
// The global memory tier of every test server: never the real ~/.claude/jarvis-memory (approve mkdirs it).
export const GLOBAL_MEMORY_DIR = join(tmpdir(), `jarvis-e2e-global-memory-${PORT}`);
process.env.XDG_CONFIG_HOME ??= CONFIG_HOME;
// Tests never reach the real audio server: PulseAudio/PipeWire clients (wpctl, pw-record, Chromium) find no socket and fail instead of muting or recording.
process.env.PULSE_SERVER = `unix:${join(process.env.JARVIS_TMP_ROOT, 'no-pulse')}`;
process.env.PIPEWIRE_REMOTE = join(process.env.JARVIS_TMP_ROOT, 'no-pipewire');
process.env.JARVIS_VOICE = '0'; process.env.JARVIS_VOICE_MUTE_OUTPUT = '0'; // a shell that has voice on must not leak into the test servers; the specs that need voice or the mute set them with the wpctl stand-in
process.env.JARVIS_ENV_FILE ??= '/dev/null'; // never read the real local env file

const server = (i: number) => {
  const port = BASE + STRIDE * i;
  return {
    // The data dir is wiped on every run and gets a runners.json with low limits (e2e/prepare-data.ts); never the real ~/.local/share/jarvis.
    command: `node e2e/prepare-data.ts ${JSON.stringify(join(tmpdir(), `jarvis-e2e-runner-sources-${port}`))} && node src/server/server.ts`,
    url: `http://127.0.0.1:${port}/api/workspaces`,
    // Nothing listens on port 1: the status poll fails fast and no spec touches the network.
    // Agent sessions run on a scripted fake of the SDK: no API calls, no cost.
    env: { PORT: String(port), XDG_DATA_HOME: join(tmpdir(), `jarvis-e2e-data-${port}`), XDG_CONFIG_HOME: join(tmpdir(), `jarvis-e2e-config-${port}`), JARVIS_FAKE_SDK: join(import.meta.dirname, 'e2e', 'fake-sdk.ts'), JARVIS_STATUS_URL: 'http://127.0.0.1:1/', JARVIS_HEALTH_PROBE: '0', JARVIS_SEED_COLLECTORS: '0', JARVIS_GLOBAL_MEMORY_DIR: join(tmpdir(), `jarvis-e2e-global-memory-${port}`), JARVIS_OPEN_CMD: join(import.meta.dirname, 'e2e', 'fake-open.sh'), JARVIS_OPEN_LOG: join(tmpdir(), `jarvis-e2e-open-${port}.log`) },
    reuseExistingServer: false,
  };
};

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: WORKERS,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { actionTimeout: 10_000, trace: process.env.CI ? 'retain-on-failure' : 'off', baseURL: ORIGIN, browserName: 'chromium', launchOptions: { args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } },
  // 10s instead of Playwright's 5s default: a poll that waits on an agent turn or a server render can outrun
  // 5s on a loaded host while the suite is green; actionTimeout is 10s already, so this matches it.
  expect: { timeout: 10_000 },
  // The runner starts one server per worker; workers only use theirs.
  webServer: Array.from({ length: WORKERS }, (_, i) => server(i)),
});
