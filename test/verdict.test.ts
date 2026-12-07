import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVerdict, gateFor, gateFromNotes, runGate, gateNote } from '../src/verdict.ts';

test('parseVerdict reads only the first non-empty line, none otherwise', () => {
  for (const v of ['verified', 'partial', 'failed']) assert.equal(parseVerdict(`VERDICT: ${v}\nnotes`), v);
  assert.equal(parseVerdict('\n\r\n  VERDICT: partial\r\nmore'), 'partial'); // leading blank lines and CRLF
  assert.equal(parseVerdict('VERDICT: partial\nchild said:\nVERDICT: verified'), 'partial'); // a quoted child report comes later
  for (const line of ['**VERDICT:** verified', '**VERDICT: verified**', 'VERDICT: **verified**', '- VERDICT: verified', '## VERDICT: verified', '1. VERDICT: verified', 'VERDICT: `verified`', 'VERDICT: Verified', 'VERDICT: VERIFIED', '  VERDICT:verified.']) assert.equal(parseVerdict(`${line}\nwork`), 'verified', line);
  assert.equal(parseVerdict('Child A:\n> VERDICT: verified\nVERDICT: partial'), 'none'); // the lead's own line is not first
  assert.equal(parseVerdict('> VERDICT: verified'), 'none'); // a quote is not the agent's verdict
  assert.equal(parseVerdict('```\nVERDICT: verified\n```'), 'none'); // inside a code block
  assert.equal(parseVerdict('work\nVERDICT: verified'), 'none'); // not first
  assert.equal(parseVerdict('VERDICT: verified-ish'), 'none');
  assert.equal(parseVerdict('Verdict: failed tests were fixed'), 'none'); // prose, not the keyword
  assert.equal(parseVerdict('the VERDICT: verified claim'), 'none');
  assert.equal(parseVerdict('VERDICT: unknown'), 'none');
  assert.equal(parseVerdict(''), 'none');
});

test('gateFor reads the per-repo command, default off', () => {
  assert.equal(gateFor('/r', undefined), undefined);
  assert.equal(gateFor('/r', 'not json'), undefined);
  assert.equal(gateFor('/other', '{"/r":"npm test"}'), undefined);
  assert.equal(gateFor('/r', '{"/r":"npm test"}'), 'npm test');
});

test('runGate passes, fails with the output tail, and kills on timeout', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-'));
  const ok = await runGate('pwd', cwd);
  assert.ok(ok.ok);
  assert.match(gateNote('pwd', ok), /gate passed/);
  const bad = await runGate('seq 1 50; exit 3', cwd);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 3);
  assert.equal(bad.tail.split('\n').length, 30);
  assert.match(bad.tail, /^21\n/);
  assert.match(gateNote('x', bad), /exit 3.*downgraded from verified to partial/s);
  const t = Date.now();
  const slow = await runGate('echo started; sleep 30', cwd, 0.3);
  assert.ok(slow.timedOut && !slow.ok && Date.now() - t < 5000);
  assert.match(slow.tail, /started/);
  assert.match(gateNote('x', slow), /timed out/);
});

test('runGate caps the tail, keeps characters whole and does not wait for a background child', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-'));
  const big = await runGate('seq 1 5000', cwd);
  assert.ok(big.tail.length <= 1500);
  assert.match(big.tail, /5000$/);
  const split = await runGate(`node -e "const b = Buffer.from('é'); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 200)"`, cwd);
  assert.equal(split.tail, 'é');
  const pidFile = join(cwd, 'bg.pid');
  const t = Date.now();
  const bg = await runGate(`sleep 30 & echo $! > ${pidFile}; echo done`, cwd, 20);
  assert.ok(bg.ok && !bg.timedOut && Date.now() - t < 5000);
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0), { code: 'ESRCH' }); // the leftover was killed
});

test('runGate settles when the shell exits even if a grandchild left the group and holds the pipes', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-'));
  const t = Date.now();
  const r = await runGate('setsid sleep 5 & echo up', cwd, 20);
  assert.ok(r.ok && !r.timedOut && Date.now() - t < 3000);
  assert.match(r.tail, /up/);
});

test('a SIGTERM to the server kills running gates', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'gate-'));
  const pidFile = join(cwd, 'g.pid');
  const srv = spawn('node', ['-e', `import(${JSON.stringify(new URL('../src/verdict.ts', import.meta.url).href)}).then((m) => m.runGate('echo $$ > ${pidFile}; sleep 60', ${JSON.stringify(cwd)}))`], { stdio: 'ignore' });
  for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 100));
  const pid = Number(readFileSync(pidFile, 'utf8'));
  srv.kill('SIGTERM');
  await new Promise((r) => srv.once('exit', r));
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('gateFromNotes: only for the project repo, trimmed, none when missing or empty', () => {
  const n = mkdtempSync(join(tmpdir(), 'jarvis-gn-'));
  assert.equal(gateFromNotes(n, '/r', '/r'), undefined);
  writeFileSync(join(n, 'gate'), ' make test\n');
  assert.equal(gateFromNotes(n, '/r', '/r'), 'make test');
  assert.equal(gateFromNotes(n, '/r', '/other'), undefined);
  assert.equal(gateFromNotes(n, undefined, '/r'), undefined);
  assert.equal(gateFromNotes(undefined, '/r', '/r'), undefined);
});
