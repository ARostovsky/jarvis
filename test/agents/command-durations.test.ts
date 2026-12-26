// Command durations: the normalized key (environment-assignment values must never survive it, everything else does),
// the append and read pair, the startup prune (30 days, newest 50 per key) and the cmd_estimate stats (median, p90,
// last).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CMD_KEEP, CMD_MAX_AGE_MS, appendCmdDuration, cmdEstimate, normalizeCommand, pruneCmdDurations, readCmdDurations } from '../../src/agents/command-durations.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-cmddur-test-')));
const file = join(tmp, 'data', 'command-durations.jsonl');

test('normalizeCommand: exact command, only env assignments and a leading cd prefix strip', () => {
  assert.equal(normalizeCommand('npx playwright test foo.spec.ts --workers=4'), 'npx playwright test foo.spec.ts --workers=4'); // exact, key cap is gone
  assert.equal(normalizeCommand('npm test'), 'npm test');
  assert.equal(normalizeCommand('npm run shots:chat'), 'npm run shots:chat'); // a differing word after the first 3 never pools
  assert.notEqual(normalizeCommand('npm run shots:chat'), normalizeCommand('npm run shots:graph'));
  assert.notEqual(normalizeCommand('npm run e2e --workers=1'), normalizeCommand('npm run e2e --workers=12')); // flag values differ, no pooling
  assert.equal(normalizeCommand('git commit -m "fix the thing"'), 'git commit -m "fix the thing"'); // quotes and args stay
  assert.equal(normalizeCommand('git log --oneline path/to/file.ts'), 'git log --oneline path/to/file.ts'); // a path stays
  assert.equal(normalizeCommand('FOO=bar BAZ=qux npx playwright test'), 'npx playwright test'); // env tokens drop anywhere
  assert.equal(normalizeCommand('FOO=bar'), 'FOO=bar'); // a lone assignment is the whole command, it stays
  assert.equal(normalizeCommand('npm test && npm run lint'), 'npm test && npm run lint'); // a compound stays whole, only a LEADING cd prefix strips
  assert.equal(normalizeCommand('echo "a b c" | grep x'), 'echo "a b c" | grep x');
  assert.equal(normalizeCommand('  npm   test  '), 'npm test'); // whitespace runs collapse
  assert.equal(normalizeCommand('env API_TOKEN=sk-secret-123 npm test'), 'env npm test'); // an assignment at position 1 drops, token and value both
  assert.equal(normalizeCommand('make SECRET=hunter2'), 'make'); // an assignment as the last token drops too
  assert.equal(normalizeCommand('time FOO=bar cmd --x=1'), 'time cmd --x=1'); // a mid-line assignment drops
  assert.ok(!normalizeCommand('env API_TOKEN=sk-secret-123 npm test').includes('sk-secret-123'));
  assert.ok(!normalizeCommand('FOO=sk-secret-123 npm test').includes('sk-secret-123')); // only the assignment VALUE is a secret here
  const long = normalizeCommand(`run ${'x'.repeat(200)} --long`);
  assert.equal(long, `run ${'x'.repeat(200)} --long`); // no cap: a long command never truncates into another key
});

test('normalizeCommand: a leading cd-compound prefix strips, so the wrapped command matches the bare one', () => {
  assert.equal(normalizeCommand('cd /abs/path && npm test'), 'npm test');
  assert.equal(normalizeCommand('cd /abs/path; npm test'), 'npm test');
  assert.equal(normalizeCommand('cd "dir with spaces" && npm run check'), 'npm run check');
  assert.equal(normalizeCommand("cd 'a b' && npm run check --silent"), 'npm run check --silent');
  assert.equal(normalizeCommand('cd /abs/path && FOO=1 npm test'), 'npm test'); // both strips in one command
  assert.equal(normalizeCommand('cd /abs/path && npm test'), normalizeCommand('cd /other/path && npm test')); // both strip to the same bare command, so they pool
  assert.equal(normalizeCommand('npm test && cd /abs/path'), 'npm test && cd /abs/path'); // a trailing cd strips nothing
  assert.equal(normalizeCommand('cd /abs/path'), 'cd /abs/path'); // a lone cd is the whole command, it stays
  assert.equal(normalizeCommand('cd /abs/path &&'), 'cd /abs/path &&'); // no command after the prefix: nothing strips
  assert.equal(normalizeCommand('echo && npm test'), 'echo && npm test'); // only a cd prefix strips, not any &&
});

test('appendCmdDuration writes one line per completed call and never an env-assignment value', () => {
  const raw = 'API_TOKEN=sk-secret-123 npx playwright test e2e/suite.spec.ts --workers=4';
  appendCmdDuration(file, { t: Date.now(), key: normalizeCommand(raw), project: 'jarvis', durS: 2.1, ms: 2100 });
  const text = readFileSync(file, 'utf8');
  assert.ok(!text.includes('sk-secret-123') && !text.includes('API_TOKEN')); // the stripped key: paths and args stay, assignment tokens drop
  assert.deepEqual(readCmdDurations(file), [{ t: readCmdDurations(file)[0].t, key: 'npx playwright test e2e/suite.spec.ts --workers=4', project: 'jarvis', durS: 2.1, ms: 2100 }]);
});

test('a torn last line after a crash is skipped on read, not on write', () => {
  writeFileSync(file, '{"t":1,"key":"a b","project":"p","durS":1,"ms":1000}\n{"t":2,"key":'); // torn
  assert.equal(readCmdDurations(file).length, 1);
  appendCmdDuration(file, { t: 3, key: 'a b', project: 'p', durS: 1, ms: 1000 });
  assert.equal(readCmdDurations(file).length, 2); // the torn line stays junk until the prune rewrites
});

test('the prune drops entries over 30 days old and keeps the newest 50 per key', () => {
  const now = Date.now(), day = 24 * 3600 * 1000;
  const f = join(tmp, 'prune.jsonl');
  const entry = (t: number, key = 'npm test') => ({ t, key, project: 'p', durS: 1, ms: 1000 });
  for (let i = 0; i < 60; i++) appendCmdDuration(f, entry(now - i * 1000)); // 60 fresh entries of one key
  appendCmdDuration(f, entry(now - 31 * day, 'old cmd')); // over 30 days
  appendCmdDuration(f, entry(now - 29 * day, 'old but kept')); // inside the window
  const kept = pruneCmdDurations(f, now);
  assert.equal(kept!.length, CMD_KEEP + 1); // 50 of the key plus the 29-day entry
  assert.equal(kept!.filter((e) => e.key === 'npm test').length, CMD_KEEP);
  assert.ok(kept!.every((e) => e.t >= now - CMD_MAX_AGE_MS));
  const again = pruneCmdDurations(f, now);
  assert.equal(again, undefined); // nothing left to remove
  assert.ok(!existsSync(`${f}.tmp`));
  assert.equal(pruneCmdDurations(join(tmp, 'missing.jsonl'), now), undefined); // a missing file needs no prune
});

test('cmd_estimate answers median, p90 and last of one exact key, unknown for a never-run command', () => {
  const f = join(tmp, 'estimate.jsonl'), now = Date.now(), day = 24 * 3600 * 1000;
  const cmd = 'npx playwright test e2e/x.spec.ts --workers=4';
  const add = (ms: number, t: number) => appendCmdDuration(f, { t, key: normalizeCommand(cmd), project: 'p', durS: Math.round(ms / 100) / 10, ms });
  add(1000, now - 5000); add(3000, now - 4000); add(30000, now - 3000); add(2000, now - 2000); // a hang (30 s) must not drag the median
  const e = cmdEstimate(f, cmd, now);
  assert.deepEqual(e, { count: 4, medianS: 3, p90S: 30, lastS: 2 }); // median of 1,2,3,30 is 3 (lower half wins ties), last by time
  assert.equal(cmdEstimate(f, 'npx playwright test e2e/x.spec.ts --workers=5', now).count, 0); // a differing flag value never pools
  assert.equal(cmdEstimate(f, `cd /abs/path && ${cmd}`, now).count, 4); // the leading cd prefix strips, exact match after it
  assert.deepEqual(cmdEstimate(f, 'never ran before', now), { count: 0, medianS: null, p90S: null, lastS: null });
  appendCmdDuration(f, { t: now - 40 * day, key: 'never ran before', project: 'p', durS: 1, ms: 1000 }); // out of the 30-day window
  assert.equal(cmdEstimate(f, 'never ran before', now).count, 0); // too old to count
});
