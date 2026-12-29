// Test config files: runners.json, metric-collectors.json and pipelines.json, the first two with low limits (a spec polls every second) and the sources folder of the test. Plain node, no Playwright import: test/setup-env.ts uses it too.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Over = { enabled?: boolean; limits?: Record<string, unknown>; defaults?: Record<string, unknown>; [k: string]: unknown };
export const testRunnersConfig = (sourcesDir: string, over: Over = {}) => ({
  version: 1, enabled: true, paths: { sourcesDir },
  ...over,
  defaults: { queueTickS: 0.1, ...over.defaults }, // one request per type every 0.1 s keeps the specs quick
  limits: { maxProcesses: 4, minPollS: 1, minSlowS: 1, minTimeoutS: 1, ...over.limits },
});
// Writes <dataHome>/jarvis/runners.json (dataHome = the XDG_DATA_HOME of the server under test).
export function writeRunnersConfig(dataHome: string, sourcesDir: string, over: Over = {}) {
  const dir = join(dataHome, 'jarvis');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'runners.json'), JSON.stringify(testRunnersConfig(sourcesDir, over), null, 2));
}

export const testCollectorConfig = (sourcesDir: string, over: Over = {}) => ({
  version: 1, enabled: true, paths: { sourcesDir },
  ...over,
  limits: { maxConcurrent: 4, minPollS: 1, minTimeoutS: 1, ...over.limits },
});
// Writes <dataHome>/jarvis/metric-collectors.json.
export function writeCollectorConfig(dataHome: string, sourcesDir: string, over: Over = {}) {
  const dir = join(dataHome, 'jarvis');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'metric-collectors.json'), JSON.stringify(testCollectorConfig(sourcesDir, over), null, 2));
}

// Both configs of a server a spec spawns with its own data dir: without them the server creates them from the
// templates, whose paths.sourcesDir points at the real home. The sources folders stay empty; these specs use no sources.
// voice.json goes along so its created-line stays out of logs the specs assert on.
export function writeServerConfigs(dataHome: string) {
  writeRunnersConfig(dataHome, join(dataHome, 'runner-sources'));
  writeCollectorConfig(dataHome, join(dataHome, 'collector-sources'));
  writeVoiceConfig(dataHome);
}

export const testPipelinesConfig = (over: Over = {}) => ({
  version: 1, enabled: true,
  ...over,
  limits: { maxPool: 50, ...over.limits },
});
// Writes <dataHome>/jarvis/pipelines.json. A server without one creates it from templates/pipelines/pipelines.example.json, with the same values.
export function writePipelinesConfig(dataHome: string, over: Over = {}) {
  const dir = join(dataHome, 'jarvis');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pipelines.json'), JSON.stringify(testPipelinesConfig(over), null, 2));
}

// The voice config of a test server: the defaults, unless the caller adds the stub commands. The on/off switch
// is not in the file: a test server with voice on also needs JARVIS_VOICE=1 in its environment.
export const testVoiceConfig = (over: Over = {}) => ({ version: 1, ...over });
// Writes <dataHome>/jarvis/voice.json. A server without one creates it from templates/voice/voice.example.json, with the same values.
export function writeVoiceConfig(dataHome: string, over: Over = {}) {
  const dir = join(dataHome, 'jarvis');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'voice.json'), JSON.stringify(testVoiceConfig(over), null, 2));
}
