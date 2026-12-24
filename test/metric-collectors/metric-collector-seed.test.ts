// The bundled host-metrics collector: the seed rules (fresh, deleted stays deleted, upgrade, user-modified) and
// the script pin of the collector registry (a manifest edit never unapproves, a script edit does).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMetricCollectorRegistry, hashCollectorFolder, loadMetricCollector } from '../../src/metric-collectors/metric-collector-sources.ts';
import { seedHostMetrics, SEED_NAME, seedsFile, TEMPLATE } from '../../src/metric-collectors/metric-collector-seed.ts';
import { runMetricCollector } from '../../src/metric-collectors/metric-collectors.ts';

delete process.env.JARVIS_SEED_COLLECTORS; // this file tests the seed itself; every other test keeps it off

const tplHash = hashCollectorFolder(TEMPLATE).sha256;
const tplScript = readFileSync(join(TEMPLATE, 'host_metrics.py'), 'utf8');
const tplManifest = JSON.parse(readFileSync(join(TEMPLATE, 'manifest.json'), 'utf8'));

// One throwaway install: a collector sources dir, a data dir with the marker and the approvals, one registry.
function install() {
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-seed-')));
  const dir = join(r, 'src'), data = join(r, 'data');
  mkdirSync(dir, { recursive: true }); mkdirSync(data, { recursive: true });
  const registry = createMetricCollectorRegistry({ data, dir, locations: () => ({ data, notes: [], projects: [] }) });
  return { r, dir, data, registry, folder: join(dir, SEED_NAME), seed: () => seedHostMetrics({ data, registry }) };
}
const status = (i: ReturnType<typeof install>) => i.registry.info(SEED_NAME).state;
const marker = (i: ReturnType<typeof install>) => JSON.parse(readFileSync(seedsFile(i.data), 'utf8'));

test('a fresh install seeds, approves and marks host-metrics; a second run changes nothing', () => {
  const i = install();
  i.seed();
  assert.ok(existsSync(i.folder));
  assert.equal(readFileSync(join(i.folder, 'host_metrics.py'), 'utf8'), tplScript);
  assert.equal(status(i), 'approved');
  assert.deepEqual(marker(i), { [SEED_NAME]: tplHash });
  assert.equal(i.registry.use(SEED_NAME).manifest.name, SEED_NAME);
  const rec = i.registry.approvals()[SEED_NAME];
  i.seed();
  assert.equal(i.registry.approvals()[SEED_NAME].approvedAt, rec.approvedAt); // already current: no re-approve
  assert.equal(marker(i)[SEED_NAME], tplHash);
});

test('JARVIS_SEED_COLLECTORS=0 skips the seed', () => {
  const i = install();
  process.env.JARVIS_SEED_COLLECTORS = '0';
  try { i.seed(); assert.equal(existsSync(i.folder), false); } finally { delete process.env.JARVIS_SEED_COLLECTORS; }
});

test('a deleted folder stays deleted: the marker survives the folder', () => {
  const i = install();
  i.seed();
  rmSync(i.folder, { recursive: true });
  i.seed();
  assert.equal(existsSync(i.folder), false);
  assert.equal(marker(i)[SEED_NAME], tplHash);
});

test('an unreadable marker never resurrects a deleted folder: it is quarantined and the folder stays gone, also on the next start', () => {
  const i = install();
  i.seed();
  rmSync(i.folder, { recursive: true });
  writeFileSync(seedsFile(i.data), '{ this is not json');
  i.seed();
  assert.equal(existsSync(i.folder), false); // a corrupt marker is not a fresh install
  assert.equal(existsSync(`${seedsFile(i.data)}.bad`), true); // the unreadable file is kept, like the approvals do
  assert.equal(existsSync(seedsFile(i.data)), false);
  i.seed(); // the next start: no marker, but the quarantined one says it is not a fresh install
  assert.equal(existsSync(i.folder), false);
});

test('a crash between approve and mark self-heals: the marker is written, the approval is not redated', () => {
  const i = install();
  // the folder is placed and approved, but the marker never landed
  cpSync(TEMPLATE, i.folder, { recursive: true });
  i.registry.approve(SEED_NAME, tplHash);
  const at0 = i.registry.approvals()[SEED_NAME].approvedAt;
  i.seed();
  assert.equal(marker(i)[SEED_NAME], tplHash); // the missing marker is healed
  assert.equal(i.registry.approvals()[SEED_NAME].approvedAt, at0); // no re-approval
  assert.equal(status(i), 'approved');
});

test('a hand-removed approval record is not silently re-approved while the marker exists', () => {
  const i = install();
  i.seed();
  writeFileSync(join(i.data, 'metric-collector-sources.json'), JSON.stringify({}, null, 2)); // the record removed by hand
  i.seed();
  assert.equal(status(i), 'unapproved'); // the removal sticks: no start-up repair
  assert.deepEqual(i.registry.approvals(), {});
  assert.equal(marker(i)[SEED_NAME], tplHash); // the marker survives untouched
});

test('a manifest edit keeps the collector approved, a script edit makes it changed', () => {
  const i = install();
  i.seed();
  const file = join(i.folder, 'manifest.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...raw, pollS: 30, label: 'Tuned', thresholds: { ...raw.thresholds, load_pct: { warn: 150, warn_exit: 120, bad: 250, bad_exit: 200 } } }, null, 2));
  assert.equal(status(i), 'approved'); // the pin is the script: the tuning stays
  assert.equal(i.registry.use(SEED_NAME).manifest.pollS, 30);
  writeFileSync(join(i.folder, 'host_metrics.py'), tplScript + '\n# edited\n');
  assert.equal(status(i), 'changed');
});

test('an untouched folder moves to a new template silently, keeping the user manifest; a modified one is never touched', () => {
  const i = install();
  // an "old release": the shipped script of the past, still at its shipped hash
  cpSync(TEMPLATE, i.folder, { recursive: true });
  writeFileSync(join(i.folder, 'host_metrics.py'), tplScript + '\n# old release\n');
  const oldHash = hashCollectorFolder(i.folder).sha256;
  mkdirSync(i.data, { recursive: true });
  writeFileSync(seedsFile(i.data), JSON.stringify({ [SEED_NAME]: oldHash }, null, 2));
  // the user tuned the manifest only: the upgrade keeps it
  const file = join(i.folder, 'manifest.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...raw, pollS: 45 }, null, 2));
  i.seed();
  assert.equal(readFileSync(join(i.folder, 'host_metrics.py'), 'utf8'), tplScript); // silently replaced
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).pollS, 45); // the tuning survives the upgrade
  assert.equal(status(i), 'approved');
  assert.equal(marker(i)[SEED_NAME], tplHash);

  // a user-modified script: never overwritten, the change surfaces through the ordinary states
  writeFileSync(join(i.folder, 'host_metrics.py'), tplScript + '\n# my tweak\n');
  const mine = readFileSync(join(i.folder, 'host_metrics.py'), 'utf8');
  i.seed();
  assert.equal(readFileSync(join(i.folder, 'host_metrics.py'), 'utf8'), mine);
  assert.equal(status(i), 'changed');
});

test('the bundled template loads and its output parses: 5 always-on tiles, null GPU tiles without nvidia-smi, no warnings', async () => {
  const { manifest } = loadMetricCollector(TEMPLATE);
  assert.deepEqual([manifest.name, manifest.command], [SEED_NAME, ['python3', 'host_metrics.py']]);
  process.env.XDG_CACHE_HOME = join(realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-seed-run-'))), 'cache');
  const ran = await runMetricCollector(TEMPLATE, manifest);
  if (!ran.ok) assert.fail(ran.error);
  assert.deepEqual(ran.warnings, []); // every field is one the parser knows
  assert.deepEqual(ran.metrics.filter((m) => m.always).map((m) => m.id), ['verdict', 'load1', 'ram_used_pct', 'disk_free_pct', 'swap_used_pct']);
  const by = Object.fromEntries(ran.metrics.map((m) => [m.id, m]));
  assert.ok(['ok', 'hold', 'bad'].includes(String(by.verdict.value)));
  assert.equal(by.verdict.state, { ok: 'ok', hold: 'warn', bad: 'bad' }[String(by.verdict.value)]);
  assert.equal(by.reason.default, false);
  assert.ok(by.load1.value === null || typeof by.load1.value === 'number');
  assert.ok(by.gpu_name.value === null || typeof by.gpu_name.value === 'string'); // nvidia-smi strictly optional: null, never an error state
  assert.ok(by.vram_used_pct.value === null || typeof by.vram_used_pct.value === 'number');
  // the thresholds are the manifest's own contract, so a user tune needs no code edit
  assert.deepEqual(Object.keys(tplManifest.thresholds), ['load_pct', 'ram_used_pct', 'disk_free_pct', 'swap_used_pct', 'swap_out', 'vram_used_pct']);
});
