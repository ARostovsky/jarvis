// The bundled host-metrics swap thresholds: a stale residue alone holds only at 60% used, active swap-out holds at
// 1 MB/s sustained over the poll. Pinned through the template's own band() so the manifest values and the verdict
// logic are tested together, plus one real run of the script for the metric shape and the two-sample rate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../templates/metric-collector/host-metrics');

test('swap verdict: 59.9% residue is ok, 60% is hold, 90% is bad; swap-out 0.9 MB/s is ok, 1 is hold, 25 is bad', () => {
  const manifest = JSON.parse(readFileSync(join(FOLDER, 'manifest.json'), 'utf8'));
  // Tonight's OOM fall left 7.8G of 24.6G (31.7%) used: a residue alone under 60% stays ok, the swap-out rate trips it.
  assert.deepEqual(manifest.thresholds.swap_used_pct, { warn: 60, warn_exit: 50, bad: 90, bad_exit: 80 });
  assert.deepEqual(manifest.thresholds.swap_out, { warn: 1, warn_exit: 0.1, bad: 25, bad_exit: 10 });
  const py = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("hm", ${JSON.stringify(join(FOLDER, 'host_metrics.py'))})
hm = importlib.util.module_from_spec(spec); spec.loader.exec_module(hm)
th = json.load(open(${JSON.stringify(join(FOLDER, 'manifest.json'))}))["thresholds"]
print(json.dumps([hm.band(v, th["swap_used_pct"], 0) for v in (59.9, 60.0, 90.0)]))`;
  assert.deepEqual(JSON.parse(execFileSync('python3', ['-c', py], { encoding: 'utf8' })), [0, 1, 2]);
  const pyRate = py.replace(/swap_used_pct/g, 'swap_out').replace('(59.9, 60.0, 90.0)', '(0.9, 1.0, 25.0)');
  assert.deepEqual(JSON.parse(execFileSync('python3', ['-c', pyRate], { encoding: 'utf8' })), [0, 1, 2]);
});

test('the script emits the swap tiles: used always on, the out rate only from the second poll on', () => {
  const cache = mkdtempSync(join(tmpdir(), 'jarvis-swap-test-'));
  const run = () => JSON.parse(execFileSync('python3', [join(FOLDER, 'host_metrics.py')], { encoding: 'utf8', env: { ...process.env, XDG_CACHE_HOME: cache } }));
  const byId = (s: any) => Object.fromEntries(s.metrics.map((m: any) => [m.id, m]));
  const first = byId(run()), second = byId(run());
  assert.equal(first.swap_used_pct.always, true); // a fifth always tile next to load, RAM and disk
  assert.equal(first.swap_used_pct.unit, '%');
  assert.ok(second.swap_out.unit === 'MB/s' && typeof second.swap_out.value === 'number'); // the baseline makes the rate
  assert.equal(first.swap_out.value, null); // first poll: no previous counter, no rate, never 0
  assert.ok(second.swap_used_pct.value === null || second.swap_used_pct.value >= 0); // a machine without swap says null
});
