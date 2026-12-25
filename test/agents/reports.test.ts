import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportAt, sharedDirs, REPORT_EXTS } from '../../src/agents/reports.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'jarvis-reports-'));
const put = (base: string, rel: string) => {
  const p = join(base, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, 'x');
  return p;
};

test('report file kinds: documents and images, nothing else', () => {
  assert.deepEqual([...REPORT_EXTS].sort(), ['.gif', '.jpeg', '.jpg', '.md', '.pdf', '.png', '.svg', '.webp']);
});

test('shared folders: the notes workspace folder first, the data-dir one always', () => {
  assert.deepEqual(sharedDirs({ id: 'ws-1', notes: '/notes' }, '/data/workspaces'), ['/notes/workspaces/ws-1/shared', '/data/workspaces/ws-1/shared']);
  assert.deepEqual(sharedDirs({ id: 'ws-2' }, '/data/workspaces'), ['/data/workspaces/ws-2/shared']);
});

test('reportAt: the relative path and mtime of a shared-folder report, undefined for anything else (the send_report validation)', () => {
  const base = dir();
  const shared = join(base, 'shared');
  put(shared, 'report.md');
  put(shared, 'debug.log');
  const at = reportAt([shared], join(shared, 'report.md'))!;
  assert.equal(at.file, 'report.md');
  assert.ok(at.mtime > 0); // the send-time mtime of the queue entry
  assert.equal(reportAt([shared], join(shared, 'nested/x.png')), undefined); // does not exist
  assert.equal(reportAt([shared], join(shared, 'debug.log')), undefined); // not a report kind
  assert.equal(reportAt([shared], join(base, 'elsewhere/report.md')), undefined); // outside, never sent either
  assert.equal(reportAt([shared], shared), undefined); // the folder itself
});
