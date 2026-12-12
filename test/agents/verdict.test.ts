import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseVerdict, autoEligible, reportLines, gateFor, gateFromNotes, runGate, gateNote, hasChanges } from '../../src/agents/verdict.ts';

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
  const srv = spawn('node', ['-e', `import(${JSON.stringify(new URL('../../src/agents/verdict.ts', import.meta.url).href)}).then((m) => m.runGate('echo $$ > ${pidFile}; sleep 60', ${JSON.stringify(cwd)}))`], { stdio: 'ignore' });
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

test('hasChanges: only a worktree as it started skips the gate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-changes-'));
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const base = git('rev-parse', 'HEAD');
  assert.equal(await hasChanges(dir, base), false, 'clean');
  writeFileSync(join(dir, 'a.txt'), 'b');
  assert.equal(await hasChanges(dir, base), true, 'uncommitted edit');
  git('checkout', '-q', '--', 'a.txt');
  git('config', 'status.showUntrackedFiles', 'no'); // a config must not hide the file
  writeFileSync(join(dir, 'new.txt'), 'n');
  assert.equal(await hasChanges(dir, base), true, 'untracked file');
  rmSync(join(dir, 'new.txt'));
  assert.equal(await hasChanges(dir, base), false, 'clean again');
  git('commit', '-q', '--allow-empty', '-m', 'work');
  assert.equal(await hasChanges(dir, base), true, 'commit beyond base');
  git('reset', '-q', '--hard', 'HEAD~1');
  assert.equal(await hasChanges(dir, base), false, 'back on base');
  git('commit', '-q', '--allow-empty', '-m', 'second');
  const tip = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', 'HEAD~1');
  assert.equal(await hasChanges(dir, tip), true, 'clean tree after a reset to a commit before base');
  writeFileSync(join(dir, '.gitignore'), 'ign.txt\n');
  git('add', '.gitignore');
  git('commit', '-q', '-m', 'ignore');
  const base2 = git('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'ign.txt'), 'x');
  assert.equal(await hasChanges(dir, base2), false, 'ignored files are no change');
  assert.equal(await hasChanges(dir, 'no-such-ref'), true, 'git error');
  assert.equal(await hasChanges(join(dir, 'missing'), base), true, 'git error: no folder');
  assert.equal(await hasChanges(dir, undefined), true, 'no base');
});

test('hasChanges: a commit hidden by a detach or a switch off the branch still counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-changes-'));
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'work');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  const base = git('rev-parse', 'HEAD');
  assert.equal(await hasChanges(dir, base, [], 'work'), false, 'clean');
  assert.equal(await hasChanges(dir, base, [], 'gone'), true, 'branch deleted or never there');
  git('commit', '-q', '--allow-empty', '-m', 'work');
  git('checkout', '-q', '--detach', base);
  assert.equal(await hasChanges(dir, base), false, 'without the branch the commit is invisible');
  assert.equal(await hasChanges(dir, base, [], 'work'), true, 'detached to base, branch has the commit');
  git('checkout', '-q', 'work');
  git('switch', '-q', '-c', 'other', base);
  assert.equal(await hasChanges(dir, base, [], 'work'), true, 'switched to another branch at base');
});

test('hasChanges: a dirty submodule is no change (--ignore-submodules=dirty)', async () => {
  const sub = mkdtempSync(join(tmpdir(), 'jarvis-sub-')), dir = mkdtempSync(join(tmpdir(), 'jarvis-changes-'));
  const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', ...a], { encoding: 'utf8' }).trim();
  g(sub, 'init', '-q', '-b', 'main');
  writeFileSync(join(sub, 's.txt'), 's');
  g(sub, 'add', '.');
  g(sub, 'commit', '-q', '-m', 'sub');
  g(dir, 'init', '-q', '-b', 'main');
  g(dir, 'submodule', 'add', '-q', sub, 'mod');
  g(dir, 'commit', '-q', '-m', 'init');
  const base = g(dir, 'rev-parse', 'HEAD');
  writeFileSync(join(dir, 'mod', 's.txt'), 'dirty'); // tracked file edited inside the submodule
  writeFileSync(join(dir, 'mod', 'u.txt'), 'untracked');
  assert.match(g(dir, 'status', '--porcelain'), /mod/, 'plain status sees it');
  assert.equal(await hasChanges(dir, base, [], 'main'), false);
});

test('autoEligible: only a whole, verified, ungated report of a finished turn', () => {
  const ok = { subtype: 'success', verdict: 'verified', text: 'VERDICT: verified', brief: 'VERDICT: verified', note: '\n[server gate passed: npm test (3s)]', queued: 0 };
  assert.equal(autoEligible(ok), true);
  assert.equal(autoEligible({ ...ok, queued: undefined }), true);
  for (const bad of [{ brief: 'VERDICT: verif\n… [TRUNCATED at 1000 of 2000 chars]' }, { note: '\n[server gate FAILED: exit 1: false (1s)]' }, { verdict: 'partial' }, { verdict: 'failed' }, { verdict: 'none' }, { subtype: 'error_max_turns' }, { queued: 1 }]) assert.equal(autoEligible({ ...ok, ...bad }), false, JSON.stringify(bad));
});

test('reportLines reads KEY lines with the marker tolerance of parseVerdict', () => {
  const t = 'VERDICT: verified\nREPORT: `/r/a.md`\n- **SIGNATURE:** ts:TS2345\n**REF**: CI-1\nSIGNATURE: none\nprose REPORT: x';
  assert.deepEqual(reportLines(t, 'REPORT'), ['/r/a.md']);
  assert.deepEqual(reportLines(t, 'SIGNATURE'), ['ts:TS2345', 'none']);
  assert.deepEqual(reportLines(t, 'REF'), ['CI-1']);
});
