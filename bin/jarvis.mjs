#!/usr/bin/env node
// jarvis [start|stop|restart|status|logs|voice-setup|runner-check|metric-collector-check|pipeline-check]: runs the server in the background and opens the UI.
import { spawn, execFileSync } from 'node:child_process';
import { openSync, readFileSync, writeFileSync, rmSync, mkdirSync, realpathSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir, cpus, totalmem } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { statusLines, resolveFlag } from '../src/server/env-flag.ts';
import { limitedCommand, limitsFromEnv } from '../src/server/limits.ts';
import { rotateLog } from '../src/server/log-rotate.ts';
import { waitRestart } from '../src/server/restart-outcome.ts';
import '../src/server/local-env.ts'; // ~/.config/jarvis/env first: PORT and XDG_DATA_HOME below may come from it

const PORT = Number(process.env.PORT ?? 7777);
const URL = `http://127.0.0.1:${PORT}`;
const ROOT = join(dirname(realpathSync(process.argv[1])), '..');
const DATA = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'jarvis');
const PID = join(DATA, 'server.pid');
const LOG = join(DATA, 'server.log');

const up = () => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false);
// /api/boot of the serving server: its pid, -1 for any HTTP answer without one (503 while a restart runs, 404 on a server too old), 0 when nothing answers.
const boot = () => fetch(`${URL}/api/boot`).then(async (r) => { if (!r.ok) return -1; return Number((await r.json()).pid) || -1; }, () => 0);
const pid = () => { try { return Number(readFileSync(PID, 'utf8')); } catch { return 0; } };

async function start() {
  let started = false;
  if (!(await up())) {
    mkdirSync(DATA, { recursive: true });
    rotateLog(LOG); // only when a new server starts, not when one already runs
    const out = openSync(LOG, 'a');
    // Detached with its own log, so it outlives this terminal.
    // Optional resource limits (JARVIS_LIMIT_*): systemd-run --scope execs the daemon in place, so child.pid stays the daemon's pid and stop still signals it. Also used by restart.
    const { argv, note } = limitedCommand([process.execPath, join(ROOT, 'src', 'server', 'server.ts')], limitsFromEnv(), cpus().length, totalmem());
    if (note) console.log(`jarvis: ${note}`);
    const child = spawn(argv[0], argv.slice(1), { cwd: ROOT, detached: true, stdio: ['ignore', out, out], env: process.env });
    child.unref();
    writeFileSync(PID, String(child.pid));
    for (let i = 0; i < 50 && !(await up()); i++) await sleep(200);
    if (!(await up())) return console.error(`server did not start, see ${LOG}`), process.exit(1);
    started = true;
  }
  console.log(`jarvis: ${URL}`);
  if (started) for (const l of statusLines()) console.log(l); // only for a server this run started: a running one keeps its own settings
  // An unfilled or broken telegram.json stops the bridge child at once: that fault also goes to this terminal, not only the server log.
  if (started && resolveFlag('JARVIS_TELEGRAM').enabled) {
    try { const { readTelegramConfig } = await import('../src/telegram/telegram-bridge.ts'); readTelegramConfig(); }
    catch (e) { console.error(`telegram bridge not started: ${e.message}`); }
  }
  // Open the tab only on a fresh boot: a check-habit run against an already-up server must not multiply tabs. --no-open suppresses even that.
  if (started && !process.argv.includes('--no-open')) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [URL], { detached: true, stdio: 'ignore' }).unref();
}

async function stop() {
  const p = pid();
  if (p) { try { process.kill(p); } catch {} }
  rmSync(PID, { force: true });
  for (let i = 0; i < 25 && (await up()); i++) await sleep(200);
  console.log((await up()) ? `still running on ${PORT} (not started by jarvis?)` : 'stopped');
}

const cmd = process.argv[2] ?? 'start';
if (cmd === 'start') await start();
else if (cmd === 'stop') await stop();
else if (cmd === 'restart') {
  // Up: ask the server to restart itself (soft restart: running turns drain first, the port never goes down),
  // then wait for the real outcome: a new pid means the handoff child took the port, the old pid means the
  // server aborted the restart and kept serving (softRestart logs the reason). Down, or a server too old for
  // /api/boot to answer a pid: plain stop + start.
  if (await up()) {
    try {
      const before = await boot();
      const r = await fetch(`${URL}/api/restart`, { method: 'POST', headers: { origin: `http://127.0.0.1:${PORT}`, 'content-type': 'application/json' } });
      if (r.ok) {
        console.log(`jarvis: restarting ${URL} (running agent turns finish first, bounded by JARVIS_RESTART_GRACE_S)`);
        if (before <= 0) { console.log('jarvis: restart outcome unknown: this server predates the outcome wait'); process.exit(0); }
        // The wait spans the drain too, not just the server's 10 s handoff window, so a long grace does not read as an abort.
        const asked = Number(process.env.JARVIS_RESTART_GRACE_S ?? 30);
        const graceS = Number.isFinite(asked) && asked >= 0 ? asked : 30;
        let interrupted = false;
        const onInt = () => { interrupted = true; };
        process.on('SIGINT', onInt); // a Ctrl-C during the wait cancels the polling; the outcome stays unknown
        const out = await waitRestart(before, boot, (graceS + 15) * 1000, () => interrupted);
        process.off('SIGINT', onInt);
        if (out === 'cancelled') { console.log('jarvis: restart outcome unknown (interrupted while waiting)'); process.exit(130); }
        if (out === 'aborted') { console.error(`jarvis: restart aborted: the new server did not come up - see ${LOG} for the reason`); process.exit(1); }
        console.log(`jarvis: restarted, pid ${out.pid}`);
        process.exit(0);
      }
    } catch {}
  }
  await stop();
  await start();
}
else if (cmd === 'voice-setup') { // creates the voice venv and downloads the models (voice/setup.sh); the venv lives where the server looks for it
  try { execFileSync('bash', [join(ROOT, 'voice', 'setup.sh'), ...process.argv.slice(3)], { stdio: 'inherit' }); } catch (e) { process.exit(e.status ?? 1); }
} else if (cmd === 'status') console.log((await up()) ? `running: ${URL} (pid ${pid() || '?'})` : 'stopped');
else if (cmd === 'logs') execFileSync('tail', ['-n', '50', '-f', LOG], { stdio: 'inherit' });
else if (cmd === 'runner-check') {
  // Validates a runner-source folder and runs it as the server would; needs no server. Exit 1 on any failure.
  const [folder, ...ids] = process.argv.slice(3);
  if (!folder || ids.length !== 1) { console.error('usage: jarvis runner-check <folder> <id>   (a runner serves one item: give exactly one id)'); process.exit(2); }
  const { runnerCheck } = await import(join(ROOT, 'src', 'runners', 'runner-check.ts'));
  const { ok, text } = await runnerCheck(folder, ids);
  console.log(text);
  process.exit(ok ? 0 : 1);
} else if (cmd === 'metric-collector-check') {
  // Validates a metric collector folder and runs it as the server would; needs no server. Exit 1 on any failure.
  const [folder] = process.argv.slice(3);
  if (!folder) { console.error('usage: jarvis metric-collector-check <folder>'); process.exit(2); }
  const { metricCollectorCheck } = await import(join(ROOT, 'src', 'metric-collectors', 'metric-collector-check.ts'));
  const { ok, text } = await metricCollectorCheck(folder);
  console.log(text);
  process.exit(ok ? 0 : 1);
} else if (cmd === 'pipeline-check') {
  // Validates a pipeline spec with the parser `pipeline_start` uses; needs no server. Exit 0 valid, 1 invalid, 2 usage. --data takes the workspace data folder, whose pipelines/ subdir holds the named specs.
  const args = process.argv.slice(3), at = args.indexOf('--data'), data = at < 0 ? undefined : args[at + 1];
  const rest = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
  if (rest.length !== 1 || (at >= 0 && !data)) { console.error('usage: jarvis pipeline-check <file|name> [--data <dir>]'); process.exit(2); }
  const { pipelineCheck, SPEC_NAME } = await import(join(ROOT, 'src', 'pipeline', 'pipeline-catalog.ts'));
  const { ok, text } = pipelineCheck(SPEC_NAME.test(rest[0]) ? rest[0] : resolve(rest[0]), data && resolve(data));
  console.log(text);
  process.exit(ok ? 0 : 1);
} else console.log('usage: jarvis [start [--no-open]|stop|restart|status|logs|voice-setup|runner-check <folder> <id>|metric-collector-check <folder>|pipeline-check <file|name> [--data <dir>]]');
