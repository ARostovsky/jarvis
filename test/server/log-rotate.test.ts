import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rotateLog } from '../../src/server/log-rotate.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'jarvis-rotate-'));
const read = (p: string) => readFileSync(p, 'utf8');

test('rotateLog: no log is a no-op', () => {
  const d = dir(), warns: string[] = [];
  rotateLog(join(d, 'server.log'), (s) => warns.push(s));
  assert.deepEqual(readdirSync(d), []);
  assert.deepEqual(warns, []);
});

test('rotateLog: log becomes .1; log + .1 shift; .2 is overwritten', () => {
  const d = dir(), log = join(d, 'server.log');
  writeFileSync(log, 'a');
  rotateLog(log);
  assert.equal(existsSync(log), false);
  assert.equal(read(`${log}.1`), 'a');
  writeFileSync(log, 'b');
  rotateLog(log);
  assert.equal(read(`${log}.1`), 'b');
  assert.equal(read(`${log}.2`), 'a');
  writeFileSync(log, 'c');
  rotateLog(log);
  assert.deepEqual([read(`${log}.1`), read(`${log}.2`)], ['c', 'b']);
  assert.deepEqual(readdirSync(d).sort(), ['server.log.1', 'server.log.2']);
});

test('rotateLog: other files stay untouched', () => {
  const d = dir(), log = join(d, 'server.log');
  for (const f of ['server.pid', 'telegram-bridge.json', 'events.jsonl']) writeFileSync(join(d, f), f);
  writeFileSync(log, 'a');
  rotateLog(log);
  for (const f of ['server.pid', 'telegram-bridge.json', 'events.jsonl']) assert.equal(read(join(d, f)), f);
});

test('rotateLog: an error warns and does not throw', () => {
  const d = dir(), log = join(d, 'server.log'), warns: string[] = [];
  writeFileSync(log, 'a');
  writeFileSync(`${log}.1`, 'old');
  mkdirSync(`${log}.2/x`, { recursive: true }); // .2 is a non-empty dir: renaming a file onto it fails
  rotateLog(log, (s) => warns.push(s));
  assert.equal(warns.length, 1);
  assert.equal(read(`${log}.1`), 'a'); // the second step still ran
});
