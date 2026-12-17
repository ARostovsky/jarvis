// `jarvis runner-check`: validates a folder and runs it as the server would.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { formats } from '../formats.ts';
import { buildArgv, buildEnv, cancelArgv, parseOutput, runRunner, type Row } from './runner-process.ts';
import { getRunnersConfig } from './runners-config.ts';
import { idOk, loadRunnerSource, type Locations, type RunnerLoaded, type RunnerManifest } from './runner-sources.ts';

export type CheckReport = { ok: boolean; text: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Runs a daemon runner as the server would: own process group, the status file in a throwaway folder, one read, then the group is killed.
async function daemonRun(folder: string, m: RunnerManifest, id: string): Promise<{ ok: boolean; rows: Map<string, Partial<Row>>; failed: Map<string, { error: string }>; warnings: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-runner-check-')), status = join(dir, 'status.json');
  const argv = buildArgv(folder, m, [id]);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    child = spawn(argv[0], argv.slice(1), {
      cwd: m.cwd === null ? folder : resolve(folder, m.cwd), detached: true, stdio: 'ignore',
      env: { ...buildEnv(m, id), JARVIS_RUNNER_ID: id, JARVIS_RUNNER_STATUS_FILE: status },
    });
    child.on('error', () => {}); // an immediate exit is seen by the poll below
    child.unref();
    const alive = () => { try { return child!.pid !== undefined && (process.kill(child!.pid, 0), true); } catch { return false; } };
    const waitS = Math.max(m.timeoutS, 3);
    const until = Date.now() + waitS * 1000;
    while (!existsSync(status) && alive() && Date.now() < until) await sleep(50);
    const bad = (error: string) => ({ ok: false, rows: new Map(), failed: new Map([[id, { error }]]), warnings: [] as string[] });
    if (!existsSync(status)) return bad(alive() ? `no status file within ${waitS}s of the start` : 'the daemon exited before writing a status file');
    const parsed = parseOutput(readFileSync(status, 'utf8'), [id], 'fast', m);
    if (!parsed.ok) return bad(parsed.error);
    const got = parsed.rows.get(id);
    if (!got) return bad('the status file holds no row for the asked id');
    return { ok: true, rows: new Map([[id, got]]), failed: new Map(), warnings: parsed.warnings };
  } finally {
    // The check never leaves the daemon running: SIGTERM to the group, SIGKILL after the configured grace.
    const pid = child?.pid;
    if (pid !== undefined) {
      const up = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
      const sig = (s: NodeJS.Signals) => { try { process.kill(-pid, s); } catch { try { process.kill(pid, s); } catch { /* gone */ } } };
      if (up()) { sig('SIGTERM'); const until = Date.now() + getRunnersConfig().limits.killGraceS * 1000; while (up() && Date.now() < until) await sleep(25); if (up()) sig('SIGKILL'); }
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

// Validates a folder and runs it exactly as the server would (argv, env, cwd, timeout), fast and (with slow_fields) slow. No approval, no location rules.
export async function runnerCheck(folder: string, ids: string[], loc?: Locations): Promise<CheckReport> {
  const out: string[] = [];
  let ok = true;
  let l;
  try { l = loadRunnerSource(folder, { loc }); } catch (e) { return { ok: false, text: `FAIL ${(e as Error).message}` }; }
  if (l.manifest.kind !== 'jobs') return { ok: false, text: `FAIL ${folder} holds a metric source (kind "metrics"), not a runner source` };
  const m = (l as RunnerLoaded).manifest;
  out.push(`runner source ${m.name} (${m.description})`, `format version ${m.schema} (current ${formats().manifest.current})`, `folder ${l.folder}`, `hash ${l.sha256}`, `files ${l.files.map((f) => `${f.path} ${f.size}B`).join(', ')}`);
  const warnings = [...l.warnings];
  const badIds = ids.filter((i) => !idOk(m, i));
  if (ids.length !== 1) { ok = false; out.push('FAIL give exactly one id: a runner serves one item'); }
  if (badIds.length) { ok = false; out.push(`FAIL id not accepted by idPattern: ${badIds.map((i) => JSON.stringify(i)).join(', ')}`); }
  if (ok) {
    const merged = new Map<string, any>();
    const report = (res: { ok: boolean; rows: Map<string, any>; failed: Map<string, { error: string; errorKind?: string }>; warnings: string[] }, mode: string, note = '') => {
      out.push(`${mode} run: ${res.ok ? 'ok' : 'FAILED'}${note}`);
      if (!res.ok) { ok = false; for (const [id, f] of res.failed) out.push(`  ${id}: ${f.error}${f.errorKind ? ` [${f.errorKind}]` : ''}`); if (m.needs.length) out.push(`  needs: ${m.needs.join('; ')}`); }
      for (const [id, r] of res.rows) merged.set(id, { ...merged.get(id), ...r });
      warnings.push(...res.warnings);
      for (const id of ids) if (res.ok && !res.rows.has(id) && mode === 'fast') warnings.push(`no row for asked id "${id}"`);
    };
    if (m.mode === 'daemon') report(await daemonRun(l.folder, m, ids[0]), 'daemon');
    else for (const mode of m.slow.length ? (['fast', 'slow'] as const) : (['fast'] as const)) report(await runRunner(l.folder, m, ids, mode), mode, mode === 'slow' ? ` (--fields ${m.slow.map((s) => s.key).join(',')})` : '');
    out.push('rows', ...[...merged.values()].map((r) => `  ${JSON.stringify(r)}`));
  }
  // The cancel command is never run here: only its argv is shown.
  if (m.cancel) out.push(`cancel (not run): ${JSON.stringify(cancelArgv(l.folder, m as Parameters<typeof cancelArgv>[1], ids[0] ?? '{id}'))}`);
  if (warnings.length) out.push('warnings', ...[...new Set(warnings)].map((w) => `  ${w}`));
  out.push(ok ? 'OK' : 'FAIL');
  return { ok, text: out.join('\n') };
}
