// The bundled host-metrics disk thresholds: normal load stays ok, hold starts only at 90% used, bad at 95% used.
// Pinned through the template's own band() so the manifest values and the verdict logic are tested together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../templates/metric-collector/host-metrics');

test('disk verdict: 89.x% used is ok, 90% is hold, 95% is bad', () => {
  const manifest = JSON.parse(readFileSync(join(FOLDER, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.thresholds.disk_free_pct, { warn: 10, warn_exit: 15, bad: 5, bad_exit: 9, low_is_bad: true });
  const py = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("hm", ${JSON.stringify(join(FOLDER, 'host_metrics.py'))})
hm = importlib.util.module_from_spec(spec); spec.loader.exec_module(hm)
th = json.load(open(${JSON.stringify(join(FOLDER, 'manifest.json'))}))["thresholds"]["disk_free_pct"]
print(json.dumps([hm.band(v, th, 0) for v in (10.1, 10.0, 5.0)]))`;
  // free pct 10.1 is 89.9% used, 10.0 is 90% used, 5.0 is 95% used; level 0 ok, 1 warn (hold), 2 bad
  assert.deepEqual(JSON.parse(execFileSync('python3', ['-c', py], { encoding: 'utf8' })), [0, 1, 2]);
});
