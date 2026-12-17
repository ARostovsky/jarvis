// `jarvis job-source-check <folder>` for a metric source: validates the folder and runs it as the server does (argv, env, cwd, timeout), then prints the metrics by group.
// For a folder of kind "jobs" it hands over to jobSourceCheck, so one command checks both kinds.
import { formats } from '../formats.ts';
import { loadRunnerSource, type Locations } from '../runners/runner-sources.ts';
import { runnerCheck, type CheckReport } from '../runners/runner-check.ts';
import { runMetricSource } from './metrics.ts';
import type { Metric } from './metrics-output.ts';

const show = (m: Metric) => {
  const v = m.value === null ? 'null' : typeof m.value === 'number' ? `${m.value}${m.unit ? ` ${m.unit}` : ''}` : JSON.stringify(m.value);
  const flags = [m.state, m.range && `range ${m.range.join('..')}`, m.text && 'text', m.always && 'always', m.default === false && 'off by default'].filter(Boolean);
  return `  ${m.id}: ${m.label} = ${v}${flags.length ? ` (${flags.join(', ')})` : ''}`;
};

export async function sourceCheck(folder: string, ids: string[], loc?: Locations): Promise<CheckReport> {
  let l;
  try { l = loadRunnerSource(folder, { loc }); } catch (e) { return { ok: false, text: `FAIL ${(e as Error).message}` }; }
  const m = l.manifest;
  if (m.kind !== 'metrics') return runnerCheck(folder, ids, loc);
  const out = [`metric source ${m.name} (${m.description})`, `format version ${m.schema} (current ${formats().manifest.current})`, `folder ${l.folder}`, `hash ${l.sha256}`, `files ${l.files.map((f) => `${f.path} ${f.size}B`).join(', ')}`, `poll every ${m.pollS}s, timeout ${m.timeoutS}s`];
  const warnings = [...l.warnings];
  let ok = true;
  if (ids.length) { ok = false; out.push('FAIL a metric source takes no ids'); }
  else {
    const t0 = Date.now(), res = await runMetricSource(l.folder, m);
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
  }
  if (warnings.length) out.push('warnings', ...[...new Set(warnings)].map((w) => `  ${w}`));
  out.push(ok ? 'OK' : 'FAIL');
  return { ok, text: out.join('\n') };
}
