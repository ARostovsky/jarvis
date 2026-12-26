// Deterministic runner source for the e2e specs: prints the row stored in $FAKE_JOBS_DIR/<id>.json for each id, so a spec changes a job by writing a file.
// `--fields cost` (the slow run) prints only id and costUsd. An id without a file is a running job.
// One line per oneshot process in $FAKE_JOBS_DIR/sweeps.log (the ids of its call): a spec counts processes and checks which ids shared one.
// Daemon mode (JARVIS_RUNNER_STATUS_FILE set, manifest mode daemon): writes the status object atomically at start and on every SIGUSR1, and records each start and signal in $FAKE_JOBS_DIR/<id>.daemon.log (one line each). SIGTERM ends it (default action).
// Id prefixes: fail- exits 1 with a stderr line, hang- sleeps past the timeout, v2- prints schema 2, extra- adds fields Jarvis does not know.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const at = argv.indexOf('--fields');
const fields = at >= 0 ? argv.splice(at, 2)[1].split(',') : undefined;
const ids = argv;

// `--cancel <id>` (manifest cancel args): records the id in $FAKE_JOBS_DIR/cancelled.log, marks the job stopped and answers like a cancel command.
if (argv[0] === '--cancel') {
  const dir = process.env.FAKE_JOBS_DIR ?? '.';
  appendFileSync(join(dir, 'cancelled.log'), `${argv[1]}\n`);
  writeFileSync(join(dir, `${argv[1]}.json`), JSON.stringify({ state: 'stopped' }));
  console.log(JSON.stringify({ schema: 1, id: argv[1], ok: true, state: 'stopped' }));
  process.exit(0);
}

const statusFile = process.env.JARVIS_RUNNER_STATUS_FILE;
if (statusFile) {
  const id = process.env.JARVIS_RUNNER_ID ?? ids[0], dir = process.env.FAKE_JOBS_DIR ?? '.';
  const write = () => {
    let row: Record<string, unknown> = { state: 'running' };
    try { row = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')); } catch {}
    writeFileSync(`${statusFile}.tmp`, JSON.stringify({ schema: 1, checked: new Date().toISOString(), rows: [{ id, ...row }] }));
    renameSync(`${statusFile}.tmp`, statusFile);
  };
  const note = (what: string) => appendFileSync(join(dir, `${id}.daemon.log`), `${what} ${process.pid}\n`);
  process.on('SIGUSR1', () => { note('signal'); write(); }); // before the first write: Jarvis signals only once a status file exists
  note('start'); write();
  setInterval(() => {}, 1 << 30); // stay alive until SIGTERM
  await new Promise(() => {});
}

// One line per oneshot process: the ids of its call (a batch sweep names every due id, a single-id call only its own).
appendFileSync(join(process.env.FAKE_JOBS_DIR ?? '.', 'sweeps.log'), `${ids.join(' ')}\n`);

// fail-: exits 1 with a stderr line, unless the spec wrote a row file for the id (then the stderr line is still printed
// but the row answers normally, so the job reaches its failed state). leak-: prints the API_TOKEN env value to stderr,
// so a spec can see the run log redact it.
const failing = ids.find((i) => i.startsWith('fail-'));
if (failing) {
  console.error('fake runner source: backend refused the request');
  if (!existsSync(join(process.env.FAKE_JOBS_DIR ?? '.', `${failing}.json`))) process.exit(1);
}
if (ids.some((i) => i.startsWith('leak-'))) console.error(String(process.env.API_TOKEN ?? ''));
if (ids.some((i) => i.startsWith('hang-'))) await new Promise((r) => setTimeout(r, 120_000));

// While $FAKE_JOBS_DIR/.hold exists the call waits (at most 1.5 s), so a spec can change several jobs and have one poll see all of them.
for (let i = 0; i < 30 && existsSync(join(process.env.FAKE_JOBS_DIR ?? '.', '.hold')); i++) await new Promise((r) => setTimeout(r, 50));

const rows = ids.map((id) => {
  let row: Record<string, unknown> = { state: 'running' };
  try { row = JSON.parse(readFileSync(join(process.env.FAKE_JOBS_DIR ?? '.', `${id}.json`), 'utf8')); } catch {}
  if (fields) return { id, ...(row.costUsd !== undefined && { costUsd: row.costUsd }) };
  return { id, ...row, ...(id.startsWith('extra-') && { flavour: 'spicy', nested: { a: 1 } }) };
});
console.log(JSON.stringify({ schema: ids.some((i) => i.startsWith('v2-')) ? 2 : 1, checked: new Date().toISOString(), rows }));
