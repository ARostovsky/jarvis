// Manifest of a metric source (kind "metrics"): a program the server runs on a timer that prints the current metrics as JSON.
// Lives in the job source folder, with the same hash-pinned approval. Pure: no registry, no SDK.
import { FormatVersionError, formats, readVersion, versionNotice } from '../formats.ts';
import { checkCommand, clamp, isObj, limits, NAME_RE, num, parseCwd, parseDescription, parseEnv, strList } from '../runners/runner-manifest-parts.ts';

export type MetricManifest = {
  schema: number; name: string; kind: 'metrics'; description: string;
  command: string[]; args: string[]; cwd: string | null;
  pollS: number; timeoutS: number;
  env: { pass: string[]; set: Record<string, string> }; needs: string[];
  screenshot?: string; // never set for a metric source, present so both manifest kinds share one shape
};

const KNOWN = new Set(['schema', 'name', 'kind', 'description', 'command', 'args', 'cwd', 'pollS', 'timeoutS', 'env', 'needs']);

// Validates manifest.json content of kind "metrics". `folderName`, when given, must equal `name`. Throws a one-line Error.
export function validateMetricManifest(raw: unknown, folderName?: string): { manifest: MetricManifest; warnings: string[] } {
  if (!isObj(raw)) throw new Error('manifest: not a JSON object');
  const L = limits(), warnings: string[] = [];
  let version: number, missing: boolean;
  try { ({ version, missing } = readVersion(formats().manifest, raw.schema)); } catch (e) { if (e instanceof FormatVersionError) throw new Error(`manifest: ${e.message}`); throw e; }
  warnings.push(...versionNotice(formats().manifest, version, missing).map((l, i) => (i ? l : `manifest: ${l}`)));
  const name = raw.name;
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error('manifest: name must match ^[a-z0-9][a-z0-9-]{0,39}$');
  if (folderName !== undefined && name !== folderName) throw new Error(`manifest: name "${name}" must equal the folder name "${folderName}"`);
  if (raw.kind !== 'metrics') throw new Error(`manifest: kind "${String(raw.kind)}" is not "metrics"`);
  const description = parseDescription(raw.description);
  const command = strList(raw.command, 'command', 40, 300);
  const args = raw.args === undefined ? [] : strList(raw.args, 'args', 40, 300);
  if (args.some((a) => a.includes('{id'))) throw new Error('manifest: args must not hold {id} or {ids} (a metric source has no ids)');
  checkCommand(command);
  const cwd = parseCwd(raw.cwd);
  const pollS = clamp(num(raw.pollS, 60, 'pollS'), L.minPollS, 3600);
  const timeoutS = clamp(num(raw.timeoutS, 20, 'timeoutS'), L.minTimeoutS, 300);
  const env = parseEnv(raw.env);
  const needs = raw.needs === undefined ? [] : strList(raw.needs, 'needs', 10, 200);
  for (const k of Object.keys(raw)) if (!KNOWN.has(k)) warnings.push(`manifest: unknown field "${k}" ignored`);
  return { manifest: { schema: version, name, kind: 'metrics', description, command, args, cwd, pollS, timeoutS, env, needs }, warnings };
}
