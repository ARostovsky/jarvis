// Preloaded by `npm test`, `npm run test:slow` and `npm run test:full` (node --import): a JARVIS_* flag in the caller's shell must not change a test result.
// Every JARVIS_* variable is dropped, then the few defaults all tests rely on are set. A test that needs another value sets it itself.
// JARVIS_TEST_LANE is the one exception: the npm scripts pin it (test = fast, test:slow, test:full), and a run outside them (a single file, say) falls back to the full lane.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testCollectorConfig, testPipelinesConfig, testRunnersConfig, testVoiceConfig } from '../e2e/runners-config-file.ts';
import { resolveRunnersConfig, setRunnersConfig } from '../src/runners/runners-config.ts';
import { resolveCollectorConfig, setCollectorConfig } from '../src/metric-collectors/metric-collectors-config.ts';
import { resolvePipelinesConfig, setPipelinesConfig } from '../src/pipeline/pipelines-config.ts';
import { resolveVoiceConfig, setVoiceConfig } from '../src/voice/voice-config.ts';

for (const k of Object.keys(process.env)) if (k.startsWith('JARVIS_') && k !== 'JARVIS_TEST_LANE') delete process.env[k];
Object.assign(process.env, {
  JARVIS_TEST_LANE: process.env.JARVIS_TEST_LANE ?? 'full', // fast skips the ten slow-lane tests, slow runs only them
  JARVIS_TMPGUARD: '0', // test servers never sweep the real /tmp
  JARVIS_ENV_FILE: '/dev/null', // never read the real local env file
  JARVIS_STATUS_URL: 'http://127.0.0.1:1/', // nothing listens on port 1: the status poll fails fast
  JARVIS_SEED_COLLECTORS: '0', // no test server seeds the bundled host-metrics collector; the seed test turns it on itself
});
// The data home of this process: a throwaway folder, so a test that touches a data file (squads.json lives in
// $XDG_DATA_HOME/jarvis) can never read or write the real ~/.local/share/jarvis. A test that needs its own sets
// XDG_DATA_HOME itself before the module it tests loads.
process.env.XDG_DATA_HOME ??= process.env.TMPDIR ? join(process.env.TMPDIR, 'data') : mkdtempSync(join(tmpdir(), 'jarvis-test-data-'));
// The runners config of this process: low limits, no dispatch log lines (the log tests switch them on), and a runner sources folder (npm test creates it under its TMPDIR root; a file run directly gets a throwaway dir). A server a test spawns has its own data folder and gets a runners.json from writeRunnersConfig.
const sourcesDir = process.env.TMPDIR ? join(process.env.TMPDIR, 'runner-sources') : mkdtempSync(join(tmpdir(), 'jarvis-runner-sources-'));
setRunnersConfig(resolveRunnersConfig(testRunnersConfig(sourcesDir, { defaults: { queueTickS: 0.01 }, log: { dispatch: false } }), [], join(tmpdir(), 'jarvis-runners')));
// The metric collectors config of this process: on, low limits, a collector sources folder of its own.
const collectorDir = process.env.TMPDIR ? join(process.env.TMPDIR, 'collector-sources') : mkdtempSync(join(tmpdir(), 'jarvis-collector-sources-'));
setCollectorConfig(resolveCollectorConfig(testCollectorConfig(collectorDir), []));
// The pipelines config of this process: on, the default limits (a test sets its own with setPipelinesConfig).
setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), []));
// The voice config of this process: the defaults (a test overrides single settings with setVoiceConfig).
setVoiceConfig(resolveVoiceConfig(testVoiceConfig(), []));
