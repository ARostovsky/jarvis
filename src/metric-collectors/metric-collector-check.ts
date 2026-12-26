// `jarvis metric-collector-check <folder>`: validates a metric collector folder and runs it as the server does (argv, env, cwd, timeout), then prints the metrics by group.
import { formats } from '../formats.ts';
import type { Locations } from '../runners/runner-sources.ts';
import { loadMetricCollector } from './metric-collector-sources.ts';
import { runMetricCollector } from './metric-collectors.ts';
import type { Metric } from './metric-collector-output.ts';

const show = (m: Metric) => {
  const v = m.value === null ? 'null' : typeof m.value === 'number' ? `${m.value}${m.unit ? ` ${m.unit}` : ''}` : JSON.stringify(m.value);
  const flags = [m.state, m.range && `range ${m.range.join('..')}`, m.text && 'text', m.always && 'always', m.default === false && 'off by default', m.headline && 'headline'].filter(Boolean);
  return `  ${m.id}: ${m.label} = ${v}${flags.length ? ` (${flags.join(', ')})` : ''}`;
};

export type CheckReport = { ok: boolean; text: string };
// Validates a folder and runs it exactly as the server would (argv, env, cwd, timeout). No approval, no location rules unless `loc` is given.
export async function metricCollectorCheck(folder: string, loc?: Locations): Promise<CheckReport> {
  let l;
  try { l = loadMetricCollector(folder, { loc }); } catch (e) { return { ok: false, text: `FAIL ${(e as Error).message}` }; }
  const m = l.manifest;
  const out = [`metric collector ${m.name} (${m.description})`, `format version ${m.schema} (current ${formats().collector.current})`, `folder ${l.folder}`, `hash ${l.sha256}`, `files ${l.files.map((f) => `${f.path} ${f.size}B`).join(', ')}`, `poll every ${m.pollS}s, timeout ${m.timeoutS}s`];
  const warnings = [...l.warnings];
  let ok = true;
  const t0 = Date.now(), res = await runMetricCollector(l.folder, m);
  out.push(`run: ${res.ok ? 'ok' : 'FAILED'} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (!res.ok) { ok = false; out.push(`  ${res.error}`); if (m.needs.length) out.push(`  needs: ${m.needs.join('; ')}`); }
  else {
    const groups = new Map<string, Metric[]>();
    for (const x of res.metrics) groups.set(x.group ?? '', [...(groups.get(x.group ?? '') ?? []), x]);
    for (const [g, list] of groups) out.push(g || '(no group)', ...list.map(show));
    out.push(`${res.metrics.length} metrics in ${groups.size} group${groups.size === 1 ? '' : 's'}`);
    if (!res.metrics.length) { ok = false; out.push('FAIL no metrics'); }
    warnings.push(...res.warnings);
  }
  if (warnings.length) out.push('warnings', ...[...new Set(warnings)].map((w) => `  ${w}`));
  out.push(ok ? 'OK' : 'FAIL');
  return { ok, text: out.join('\n') };
}
