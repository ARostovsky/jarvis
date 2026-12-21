// Seeds the bundled host-metrics collector (templates/metric-collector/host-metrics) into the collector sources
// folder once at server start, after the collector config is in. Fresh install: copy the template, verify the copy
// against the template's hash, approve it and record the shipped hash in a marker OUTSIDE the folder (with the
// approval records, so deleting the folder does not delete the marker: a deleted folder stays deleted).
// Upgrade: a folder still at the shipped hash (the user never touched the script) is silently replaced with the new
// template and re-approved; the on-disk manifest.json is kept, because it holds the user's tuning (pollS, thresholds,
// label) and the pin does not cover it. A folder the user changed is never overwritten: an edited script already
// shows as changed in the dialog, an edited manifest stays approved. JARVIS_SEED_COLLECTORS=0 skips all of it (tests).
import { randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { logLine } from '../server/perf.ts';
import type { Registry } from '../runners/runner-sources.ts';
import type { MetricManifest } from './metric-collector-manifest.ts';
import { hashCollectorFolder } from './metric-collector-sources.ts';
import { metricCollectorsOn } from './metric-collectors-wiring.ts';

export const SEED_NAME = 'host-metrics';
export const TEMPLATE = fileURLToPath(new URL('../../templates/metric-collector/host-metrics', import.meta.url));

// The marker file: { "<name>": "<shipped script hash>" } per seeded collector, next to the approval records.
export const seedsFile = (data: string) => join(data, 'metric-collector-seeds.json');

function readSeeds(data: string): { seeds: Record<string, string>; bad: boolean } {
  // No marker: a fresh install, unless a quarantined one sits next to it (a past start found it unreadable and renamed
  // it), which must never read as fresh again or the next start would resurrect a user-deleted folder.
  if (!existsSync(seedsFile(data))) return { seeds: {}, bad: existsSync(`${seedsFile(data)}.bad`) };
  try {
    const v = JSON.parse(readFileSync(seedsFile(data), 'utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const out: Record<string, string> = {};
      for (const [k, x] of Object.entries(v)) if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(k) && typeof x === 'string') out[k] = x;
      return { seeds: out, bad: false };
    }
  } catch {}
  // Unreadable marker: quarantine it like the approvals do, never read it as "nothing was ever shipped" (that would
  // re-seed, and so resurrect, a folder the user deleted while the marker was corrupt).
  try { renameSync(seedsFile(data), `${seedsFile(data)}.bad`); } catch {}
  return { seeds: {}, bad: true };
}
function writeSeeds(data: string, seeds: Record<string, string>): void {
  mkdirSync(data, { recursive: true });
  const tmp = `${seedsFile(data)}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(seeds, null, 2)}\n`);
  renameSync(tmp, seedsFile(data));
}

// Puts the template folder in place (the previous version goes through the registry's own .prev- recovery naming,
// so a crash mid-swap is healed at the next start). `keepManifest` keeps the manifest of the folder being replaced.
function place(registry: Registry<MetricManifest>, tplHash: string, keepManifest: string | undefined): string {
  const folder = registry.folderOf(SEED_NAME), dir = dirname(folder);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.new-${SEED_NAME}-${randomBytes(4).toString('hex')}`);
  rmSync(tmp, { recursive: true, force: true });
  cpSync(TEMPLATE, tmp, { recursive: true });
  if (hashCollectorFolder(tmp).sha256 !== tplHash) { rmSync(tmp, { recursive: true, force: true }); throw new Error('the copied template does not match the template hash'); }
  if (keepManifest !== undefined) { try { JSON.parse(readFileSync(keepManifest, 'utf8')); copyFileSync(keepManifest, join(tmp, 'manifest.json')); } catch {} }
  const prev = join(dir, `.prev-${SEED_NAME}`);
  rmSync(prev, { recursive: true, force: true });
  if (existsSync(folder)) renameSync(folder, prev);
  renameSync(tmp, folder);
  rmSync(prev, { recursive: true, force: true });
  return folder;
}

export function seedHostMetrics(o: { data: string; registry: Registry<MetricManifest> }): void {
  if (process.env.JARVIS_SEED_COLLECTORS === '0' || !metricCollectorsOn()) return;
  const tplHash = (() => { try { return hashCollectorFolder(TEMPLATE).sha256; } catch (e) { logLine(`metric collectors: the bundled ${SEED_NAME} template is invalid, not seeded: ${(e as Error).message}`); return undefined; } })();
  if (tplHash === undefined) return;
  const { seeds, bad } = readSeeds(o.data), shipped = seeds[SEED_NAME];
  const folder = o.registry.folderOf(SEED_NAME);
  const approve = () => { try { o.registry.approve(SEED_NAME, tplHash); } catch (e) { logLine(`metric collectors: seeding ${SEED_NAME} failed: ${(e as Error).message}`); return false; } return true; };
  const mark = () => { if (seeds[SEED_NAME] !== tplHash) writeSeeds(o.data, { ...seeds, [SEED_NAME]: tplHash }); };

  if (!existsSync(folder)) {
    if (shipped !== undefined || bad) return; // the user deleted the folder (or the marker is unreadable, so unknown): it stays deleted
    try { place(o.registry, tplHash, undefined); } catch (e) { logLine(`metric collectors: seeding ${SEED_NAME} failed: ${(e as Error).message}`); return; }
    if (approve()) { logLine(`metric collectors: seeded ${SEED_NAME} from the bundled template`); mark(); }
    return;
  }
  const cur = (() => { try { return hashCollectorFolder(folder).sha256; } catch { return undefined; } })();
  if (cur === tplHash) { // already the current template
    // A crash between approve() and mark() leaves the folder here with the approval recorded but no marker: heal the
    // marker. The approval record itself is never repaired: a user-removed approval stays removed (it comes back only
    // with a real seed or upgrade, both of which the user can see).
    if (shipped === undefined && o.registry.approvals()[SEED_NAME]?.sha256 === tplHash) mark();
    return;
  }
  if (shipped === undefined) return; // never seeded by us (or a crash before the marker): a folder that is not ours stays as it is
  if (cur !== shipped) return; // the user changed the script: never overwrite; the dialog shows the change
  // untouched at the last shipped hash: silently move to the new template, keeping the user's manifest
  try { place(o.registry, tplHash, join(folder, 'manifest.json')); } catch (e) { logLine(`metric collectors: updating ${SEED_NAME} failed: ${(e as Error).message}`); return; }
  if (approve()) { logLine(`metric collectors: updated ${SEED_NAME} to the bundled template`); mark(); }
}
