// Edits manifest.json of an installed metric collector through the server: label, description, pollS, timeoutS and the
// values of env.set keys the manifest already has (no new keys, no code file, no rename). The file is rewritten
// atomically (temp file + rename) and the approval re-recorded through the registry's own approve path, so an
// approved collector stays approved: the pin is the script hash, which this edit never touches.
// Pure Node, no SDK, no import of agents.ts.
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NAME_RE, type Registry } from '../runners/runner-sources.ts';
import { isObj } from '../runners/runner-manifest-parts.ts';
import { validateMetricManifest, type MetricManifest } from './metric-collector-manifest.ts';
import { hashCollectorFolder } from './metric-collector-sources.ts';
import { getCollectorConfig } from './metric-collectors-config.ts';

const NAME = 'metric collector config';
// One plain message in the house form. `allowed` is the rule text.
const bad = (what: string, is: unknown, allowed: string) => `${NAME}: ${what} is ${JSON.stringify(is) ?? 'missing'}. Allowed: ${allowed}.`;

// Applies the patch to the manifest of the installed collector `name`. Each present key of `patch` on its own;
// `env` holds only existing env.set keys with their new values. Throws a one-line Error; never leaves a
// half-written manifest.json. Re-pins the approval only when the collector had one and its pin still matches the
// folder (a collector that changed out-of-band is refused, so the save cannot silently approve that change too);
// an unapproved folder stays unapproved, the edit shows in its files like any other change.
export function editMetricCollectorConfig(reg: Registry<MetricManifest>, name: string, patch: { label?: unknown; description?: unknown; pollS?: unknown; timeoutS?: unknown; env?: unknown }): { sha256: string; approved: boolean } {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error(`${NAME}: name is not a metric collector name`);
  const i = reg.info(name);
  if (!i.manifest) throw new Error(`${NAME}: ${name} is invalid: ${i.error ?? 'it has no manifest'}`);
  // A crash of an earlier save may have left one of our temp files, which alone would flip the folder off its pin.
  // Remove those first (only our own random names), so the pin check below sees the user's real changes only.
  for (const f of readdirSync(i.folder)) if (/^manifest\.json\.[0-9a-f]{8}\.tmp$/.test(f)) rmSync(join(i.folder, f), { force: true });
  if (reg.info(name).state === 'changed') throw new Error(`${NAME}: ${name} changed since approval, approve or reject that change first`);
  if (patch.label !== undefined && typeof patch.label !== 'string') throw bad('Label', patch.label, 'one line of text');
  if (patch.description !== undefined && typeof patch.description !== 'string') throw bad('Description', patch.description, 'one line of text');
  const L = getCollectorConfig().limits;
  const seconds = (what: string, v: unknown, lo: number, hi: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(what, v, `a number of seconds from ${lo} to ${hi}`);
    if (v < lo || v > hi) throw new Error(`${NAME}: ${what} is ${v}. Allowed: a number of seconds from ${lo} to ${hi}.`);
    return v;
  };
  const pollS = patch.pollS === undefined ? undefined : seconds('Poll every', patch.pollS, L.minPollS, L.maxPollS);
  const timeoutS = patch.timeoutS === undefined ? undefined : seconds('Timeout', patch.timeoutS, L.minTimeoutS, L.maxTimeoutS);
  let env: Record<string, string> | undefined;
  if (patch.env !== undefined) {
    if (!isObj(patch.env)) throw bad('Env values', patch.env, 'the manifest keys with their new text values');
    const set = i.manifest.env.set;
    env = {};
    for (const [k, v] of Object.entries(patch.env)) {
      if (!(k in set)) throw new Error(`${NAME}: env key ${JSON.stringify(k)} is not in the manifest. Allowed: only the keys it already has${Object.keys(set).length ? ` (${Object.keys(set).join(', ')})` : ''}.`);
      if (typeof v !== 'string') throw bad(`Env value ${k}`, v, 'a text value');
      env[k] = v;
    }
    if (!Object.keys(env).length) env = undefined; // an empty object sets nothing
  }
  if (patch.label === undefined && patch.description === undefined && pollS === undefined && timeoutS === undefined && env === undefined)
    throw new Error(`${NAME}: nothing to set. Allowed: Label, Description, Poll every, Timeout, env values.`);
  const file = join(i.folder, 'manifest.json');
  let raw: Record<string, unknown>;
  const oldText = readFileSync(file, 'utf8');
  try { raw = JSON.parse(oldText); } catch (e) { throw new Error(`manifest.json: ${(e as Error).message}`); }
  if (!isObj(raw)) throw new Error('manifest.json: the file is not a JSON object');
  const next: Record<string, unknown> = { ...raw };
  // An empty label is the fallback: the key leaves the manifest, the UI shows the name again.
  if (patch.label !== undefined) { const t = patch.label.trim(); if (t) next.label = t; else delete next.label; }
  if (patch.description !== undefined) next.description = patch.description.trim();
  if (pollS !== undefined) next.pollS = pollS;
  if (timeoutS !== undefined) next.timeoutS = timeoutS;
  if (env !== undefined) {
    const curEnv = isObj(next.env) ? next.env : {};
    const curSet = isObj(curEnv.set) ? curEnv.set : {};
    next.env = { ...curEnv, set: { ...curSet, ...env } };
  }
  validateMetricManifest(next, name); // the same rules as at approval; throws the first problem as one line
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, file); // atomic: a poll never reads a half-written manifest
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
  const { sha256 } = hashCollectorFolder(i.folder); // the script pin: a manifest edit leaves it where it was
  const approved = name in reg.approvals();
  if (approved) {
    try {
      reg.approve(name, sha256); // the folder is at exactly this hash: the existing path records the new pin
    } catch (e) {
      const back = `${file}.${randomBytes(4).toString('hex')}.tmp`;
      try { writeFileSync(back, oldText); renameSync(back, file); } catch {} // best effort: the old pin matches again
      throw e;
    }
  }
  return { sha256, approved };
}
