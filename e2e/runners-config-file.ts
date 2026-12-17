// A runners.json for tests: low limits (a spec polls every second) and the runner sources folder of the test. Plain node, no Playwright import: test/setup-env.ts uses it too.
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
