// Edits manifest.json of an installed runner source through the server: the optional display label
// (shown instead of the name in the UI; the name stays the id everywhere). The file is rewritten
// atomically (temp file + rename) and the approval re-pinned at the new hash through the registry's
// own approve path, so an approved runner stays approved: the edit is Jarvis's own write, the code
// files are untouched. Pure Node, no SDK, no import of agents.ts.
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashFolder, NAME_RE, validateManifest, type Registry } from './runner-sources.ts';

const NAME = 'runner source config';
// One plain message in the house form. `allowed` is the rule text.
const bad = (what: string, is: unknown, allowed: string) => `${NAME}: ${what} is ${JSON.stringify(is) ?? 'missing'}. Allowed: ${allowed}.`;

// Applies the patch to the manifest of the installed runner source `name`. Each present key of
// `patch` on its own; a null (or empty) label removes the field. Throws a one-line Error; never
// leaves a half-written manifest.json. Re-pins the approval only when the source had one and its
// pin still matches the folder (a source that changed out-of-band is refused, so the save cannot
// silently approve that change too); an unapproved folder stays unapproved, the edit shows in its
// files like any other change.
export function editRunnerSourceConfig(reg: Registry, name: string, patch: { label?: unknown }): { sha256: string; approved: boolean } {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error(`${NAME}: name is not a runner source name`);
  if (patch.label === undefined) throw new Error(`${NAME}: nothing to set. Allowed: label.`);
  const i = reg.info(name);
  if (!i.manifest) throw new Error(`${NAME}: ${name} is invalid: ${i.error ?? 'it has no manifest'}`);
  // A crash of an earlier save may have left one of our temp files, which alone would flip the folder off its pin.
  // Remove those first (only our own random names), so the pin check below sees the user's real changes only.
  for (const f of readdirSync(i.folder)) if (/^manifest\.json\.[0-9a-f]{8}\.tmp$/.test(f)) rmSync(join(i.folder, f), { force: true });
  if (reg.info(name).state === 'changed') throw new Error(`${NAME}: ${name} changed since approval, approve or reject that change first`);
  const label = patch.label === null ? null : typeof patch.label === 'string' ? patch.label.trim() : '';
  if (label !== null && !label) throw bad('label', patch.label, 'one line of text, or null to remove it');
  const file = join(i.folder, 'manifest.json');
  let raw: Record<string, unknown>;
  const oldText = readFileSync(file, 'utf8');
  try { raw = JSON.parse(oldText); } catch (e) { throw new Error(`manifest.json: ${(e as Error).message}`); }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('manifest.json: the file is not a JSON object');
  const next: Record<string, unknown> = { ...raw };
  if (label === null) delete next.label; else next.label = label;
  validateManifest(next, name); // the same rules as at approval; throws the first problem as one line
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, file); // atomic: a poll never reads a half-written manifest
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
  const { sha256 } = hashFolder(i.folder, 'runner source folder');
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
