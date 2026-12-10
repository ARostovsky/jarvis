import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPEN_ITEMS_FORMAT, archiveNotes, countOpenItems, migrateArchivedNotes, arbiterNotesPrompt, ensureWorkspaceNotes, lintOpenItems, migrationNotice, parseOpenItems, restoreArchivedNotes, saveTurnText, workspaceDir, writeIndex } from '../../src/notes/notes-layout.ts';
import { resetSeed } from '../../src/agents/reset.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'jarvis-layout-'));
const meta = (notes?: string) => ({ id: 'my-ws-ab12', name: 'My WS', ...(notes ? { notes } : {}) });

test('templates are created once and never overwritten', () => {
  const notes = tmp();
  const first = ensureWorkspaceNotes(meta(notes));
  assert.equal(first.created.length, 2);
  const dir = workspaceDir({ id: 'my-ws-ab12', notes });
  assert.match(readFileSync(join(dir, 'status.md'), 'utf8'), /^# Status: My WS\n.*my-ws-ab12[^]*Summary:/);
  writeFileSync(join(dir, 'status.md'), 'edited by user');
  assert.deepEqual(ensureWorkspaceNotes(meta(notes)).created, []);
  assert.equal(readFileSync(join(dir, 'status.md'), 'utf8'), 'edited by user');
});

test('no notes folder: nothing written', () => {
  assert.deepEqual(ensureWorkspaceNotes(meta()).created, []);
});

test('bad id throws', () => {
  for (const id of ['../x', 'a/b', 'A', '']) assert.throws(() => ensureWorkspaceNotes({ id, name: 'n', notes: tmp() }), /bad workspace id/);
});

test('a symlinked workspaces folder, id folder or file is refused or left alone', () => {
  const outside = tmp();
  const a = tmp();
  symlinkSync(outside, join(a, 'workspaces'));
  assert.throws(() => ensureWorkspaceNotes(meta(a)), /not a plain folder/);
  const b = tmp();
  mkdirSync(join(b, 'workspaces'));
  symlinkSync(outside, join(b, 'workspaces', 'my-ws-ab12'));
  assert.throws(() => ensureWorkspaceNotes(meta(b)), /not a plain folder/);
  const c = tmp();
  mkdirSync(join(c, 'workspaces', 'my-ws-ab12'), { recursive: true });
  symlinkSync(join(outside, 'target.md'), join(c, 'workspaces', 'my-ws-ab12', 'status.md'));
  ensureWorkspaceNotes(meta(c));
  assert.ok(!existsSync(join(outside, 'target.md')));
  assert.ok(!existsSync(join(outside, 'status.md')) && !existsSync(join(outside, 'open-items.md')));
});

test('parseOpenItems reads the three kinds, both date orders and [X]', () => {
  const { items, invalid } = parseOpenItems([
    '# Open items', 'prose', '',
    '- [ ] 25-11-2026 Merge branch',
    '- [~] 2026-11-25 Push main (waiting on user)',
    '- [x] Alerts fixed verified 19-11-2026: gh api shows 0',
    '- [X] Upper verified 20-11-2026: ok',
    '- [x] It said verified 01-01-2026: x and then verified 02-01-2026: real check',
  ].join('\n'));
  assert.deepEqual(invalid, []);
  assert.deepEqual(items.map((i) => i.kind), ['open', 'parked', 'done', 'done', 'done']);
  assert.equal(items[1].text, 'Push main (waiting on user)');
  assert.equal(items[2].check, 'gh api shows 0');
  assert.equal(items[4].text, 'It said verified 01-01-2026: x and then');
  assert.equal(items[4].date, '02-01-2026');
});

test('parseOpenItems returns bad "- [" lines as invalid', () => {
  const { items, invalid } = parseOpenItems('- [ ] no date here\n- [x] done without check\n- [!] 25-11-2026 x\n- [ ] 25-11-2026 ok');
  assert.equal(items.length, 1);
  assert.equal(invalid.length, 3);
});

test('the template comment blocks contain no item', () => {
  const notes = tmp();
  ensureWorkspaceNotes(meta(notes));
  const text = readFileSync(join(workspaceDir({ id: 'my-ws-ab12', notes }), 'open-items.md'), 'utf8');
  assert.deepEqual(parseOpenItems(text), { items: [], invalid: [] });
});

test('format sentence and arbiter notes paragraph', () => {
  for (const s of ['DD-MM-YYYY', '(you)', 'never for routine work', '[~]', '(waiting on user)', '(not verified)', 'verified', 'open-items.md']) assert.ok(OPEN_ITEMS_FORMAT.includes(s), s);
  const m = { ...meta('/n'), notes: '/n' };
  const p = arbiterNotesPrompt(m, '/n/workspaces/my-ws-ab12');
  for (const s of ['/n/workspaces/my-ws-ab12', 'Summary:', 'DD-MM-YYYY', 'legacy shared files', OPEN_ITEMS_FORMAT, 'journal/YYYY-MM-DD.md', 'index.md', 'notes_message']) assert.ok(p.includes(s), s);
  assert.ok(!p.includes('Mark your status.md entries'));
});

test('save turn texts name the own files and the format', () => {
  const m = { ...meta('/n'), notes: '/n' };
  for (const kind of ['forced', 'auto'] as const) {
    const t = saveTurnText(kind, '/n/workspaces/my-ws-ab12', 160_000);
    for (const s of ['/n/workspaces/my-ws-ab12/status.md', '/n/workspaces/my-ws-ab12/open-items.md', '/n/workspaces/my-ws-ab12/journal/', OPEN_ITEMS_FORMAT]) assert.ok(t.includes(s), s);
  }
  assert.match(saveTurnText('auto', 'w', 160_000), /^\[context 160k tokens/);
  assert.match(saveTurnText('forced', 'w'), /^\[reset ordered by the user\]/);
});

test('migration notice and seed point to the workspace folder', () => {
  const m = { ...meta('/n'), notes: '/n' };
  assert.match(migrationNotice(m, '/n/workspaces/x'), /^\[notes layout changed\][^]*\/n\/workspaces\/x[^]*"My WS"/);
  const seed = resetSeed({ workspace: 'W', notes: '/n', wsNotes: '/n/workspaces/x', agents: [], last: '', unhandled: [], handled: [] });
  for (const s of ['/n/workspaces/x/status.md', '/n/workspaces/x/open-items.md', '/n/workspaces/']) assert.ok(seed.includes(s), s);
});

test('the (you) tag is read on open and parked items and removed from the text', () => {
  const { items, invalid } = parseOpenItems('- [ ] 25-11-2026 (you) Decide the name\n- [~] 25-11-2026 (you) Push (waiting on user)\n- [ ] 25-11-2026 Run e2e\n- [ ] 25-11-2026 (you)');
  assert.deepEqual(items.map((i) => [i.you, i.text]), [[true, 'Decide the name'], [true, 'Push (waiting on user)'], [false, 'Run e2e']]);
  assert.equal(invalid.length, 1); // the tag alone is no item
});

test('index lists every workspace folder with summary and counts, atomically, and skips symlinks', () => {
  const notes = tmp(), outside = tmp();
  ensureWorkspaceNotes({ id: 'a-1111', name: 'A [x]', notes });
  ensureWorkspaceNotes({ id: 'b-2222', name: 'B', notes });
  writeFileSync(join(notes, 'workspaces', 'a-1111', 'status.md'), '# S\nSummary: doing A\n');
  writeFileSync(join(notes, 'workspaces', 'a-1111', 'open-items.md'), '- [ ] 25-11-2026 (you) Decide\n- [~] 25-11-2026 Wait\n- [x] Done verified 25-11-2026: ok\n');
  symlinkSync(outside, join(notes, 'workspaces', 'evil-3333'));
  const f = writeIndex(notes, (id) => (id === 'a-1111' ? 'A [x]' : undefined))!;
  const text = readFileSync(f, 'utf8');
  assert.ok(text.includes('- [A x](a-1111/status.md): doing A (open: 2, you: 1)'));
  assert.ok(text.includes('- [b-2222](b-2222/status.md): - (open: 0, you: 0)')); // the template placeholder is no summary
  assert.ok(!text.includes('evil'));
  assert.deepEqual(readdirSync(join(notes, 'workspaces')).filter((n) => n.includes('tmp')), []);
  // a failure (symlinked workspaces folder) is not fatal
  const bad = tmp();
  symlinkSync(outside, join(bad, 'workspaces'));
  assert.equal(writeIndex(bad), undefined);
  assert.deepEqual(readdirSync(outside), []);
});

test('the journal folder is created with the workspace folder', () => {
  const notes = tmp();
  ensureWorkspaceNotes(meta(notes));
  assert.ok(existsSync(join(workspaceDir({ id: 'my-ws-ab12', notes }), 'journal')));
});

test('index never writes through a planted temp name or a linked index.md', () => {
  const notes = tmp(), other = tmp();
  ensureWorkspaceNotes(meta(notes));
  const root = join(notes, 'workspaces');
  writeFileSync(join(other, 'README.md'), 'precious');
  linkSync(join(other, 'README.md'), join(root, `.index-${process.pid}.tmp`)); // the old predictable name
  linkSync(join(other, 'README.md'), join(root, 'index.md'));
  symlinkSync(join(other, 'README.md'), join(root, '.index-0000.tmp'));
  assert.ok(writeIndex(notes));
  assert.equal(readFileSync(join(other, 'README.md'), 'utf8'), 'precious');
  assert.match(readFileSync(join(root, 'index.md'), 'utf8'), /^# Workspaces/);
});

test('parser: an unclosed comment opener hides nothing, indented items and impossible dates are invalid', () => {
  const stray = parseOpenItems('<!-- stray opener\n- [ ] 25-11-2026 still seen\n- [~] 25-11-2026 also (not verified)\n<!-- real -->\n-->');
  assert.deepEqual(stray.items.map((i) => i.text), ['still seen', 'also (not verified)']);
  const opener = parseOpenItems('- [ ] 25-11-2026 item <!-- note\nprose\n-->\n- [ ] 25-11-2026 next');
  assert.deepEqual(opener.items.map((i) => i.text), ['item <!-- note', 'next']);
  const far = parseOpenItems(`<!-- opener\n${'prose\n'.repeat(12)}- [ ] 25-11-2026 far item\n-->`);
  assert.equal(far.items.length, 1);
  const { items, invalid } = parseOpenItems('  - [ ] 25-11-2026 indented\n- [ ] 99-99-9999 nonsense\n- [ ] 31-02-2026 no such day\n- [ ] 2026-13-01 no such month\n- [x] x verified 40-01-2026: y\n- [ ] 29-02-2028 leap day');
  assert.deepEqual(items.map((i) => i.text), ['leap day']);
  assert.equal(invalid.length, 5);
});

test('restore moves workspaces/_archive/<id> back, never over an existing folder', () => {
  const notes = tmp();
  const m = meta(notes);
  assert.equal(restoreArchivedNotes(m), 'none');
  mkdirSync(join(notes, 'workspaces', '_archive', m.id), { recursive: true });
  writeFileSync(join(notes, 'workspaces', '_archive', m.id, 'status.md'), 'old');
  assert.equal(restoreArchivedNotes(m), 'moved');
  assert.equal(readFileSync(join(notes, 'workspaces', m.id, 'status.md'), 'utf8'), 'old');
  assert.ok(!existsSync(join(notes, 'workspaces', '_archive', m.id)));
  // collision: both stay, nothing thrown
  mkdirSync(join(notes, 'workspaces', '_archive', m.id), { recursive: true });
  writeFileSync(join(notes, 'workspaces', '_archive', m.id, 'status.md'), 'archived');
  assert.equal(restoreArchivedNotes(m), 'collision');
  assert.equal(readFileSync(join(notes, 'workspaces', m.id, 'status.md'), 'utf8'), 'old');
  assert.equal(readFileSync(join(notes, 'workspaces', '_archive', m.id, 'status.md'), 'utf8'), 'archived');
});

test('restore refuses a symlinked _archive and logs a warning on collision', (t) => {
  const notes = tmp(), outside = tmp(), m = meta(notes);
  mkdirSync(join(outside, m.id));
  mkdirSync(join(notes, 'workspaces'));
  symlinkSync(outside, join(notes, 'workspaces', '_archive'));
  assert.throws(() => restoreArchivedNotes(m), /not a plain folder/);
  assert.ok(existsSync(join(outside, m.id)));
  const n2 = tmp();
  for (const d of [join(n2, 'workspaces', '_archive', m.id), join(n2, 'workspaces', m.id)]) mkdirSync(d, { recursive: true });
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(restoreArchivedNotes(meta(n2)), 'collision');
  assert.equal(warn.mock.calls.length, 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /not restoring .*exists/);
});

test('the index ignores workspaces/_archive', () => {
  const notes = tmp();
  ensureWorkspaceNotes(meta(notes));
  mkdirSync(join(notes, 'workspaces', '_archive', 'gone-1111'), { recursive: true });
  writeFileSync(join(notes, 'workspaces', '_archive', 'gone-1111', 'status.md'), 'Summary: archived\n');
  const text = readFileSync(writeIndex(notes)!, 'utf8');
  assert.ok(text.includes('(my-ws-ab12/status.md)') && !text.includes('gone-1111') && !text.includes('_archive'));
});

const ws = (notes: string, id = 'my-ws-ab12') => join(notes, 'workspaces', id);

test('archive moves the folder with open and parked counts, restore returns it', () => {
  const notes = tmp(), m = meta(notes);
  ensureWorkspaceNotes(m);
  writeFileSync(join(ws(notes), 'open-items.md'), '- [ ] 25-11-2026 a\n- [ ] 25-11-2026 (you) b\n- [~] 25-11-2026 c (waiting on user)\n- [x] d verified 25-11-2026: e\n');
  assert.deepEqual(countOpenItems({ id: m.id, notes }), { open: 2, parked: 1 });
  assert.deepEqual(archiveNotes(m), { result: 'moved', open: 2, parked: 1 });
  assert.ok(!existsSync(ws(notes)));
  assert.ok(existsSync(join(ws(notes, '_archive'), m.id, 'journal')) || existsSync(join(ws(notes, '_archive'), m.id, 'status.md')));
  assert.ok(!readFileSync(writeIndex(notes)!, 'utf8').includes(m.id));
  assert.equal(restoreArchivedNotes(m), 'moved');
  assert.match(readFileSync(join(ws(notes), 'open-items.md'), 'utf8'), /\] 25-11-2026 a/);
});

test('archive: existing target stays untouched, missing source does nothing, no notes folder does nothing', (t) => {
  const notes = tmp(), m = meta(notes);
  assert.equal(archiveNotes(m).result, 'none');
  assert.equal(archiveNotes(meta()).result, 'none');
  ensureWorkspaceNotes(m);
  mkdirSync(join(ws(notes, '_archive'), m.id), { recursive: true });
  writeFileSync(join(ws(notes, '_archive'), m.id, 'status.md'), 'older');
  t.mock.method(console, 'warn', () => {});
  assert.equal(archiveNotes(m).result, 'collision');
  assert.ok(existsSync(join(ws(notes), 'status.md')));
  assert.equal(readFileSync(join(ws(notes, '_archive'), m.id, 'status.md'), 'utf8'), 'older');
});

test('migration moves archived ids once, never an active workspace', (t) => {
  const notes = tmp(), shared = { id: 'a-1111', name: 'A', notes }, other = { id: 'b-2222', name: 'B', notes }, live = { id: 'c-3333', name: 'C', notes };
  for (const m of [shared, other, live]) ensureWorkspaceNotes(m);
  const log = t.mock.method(console, 'log', () => {});
  const moved = migrateArchivedNotes([shared, other], (id) => id === 'b-2222'); // b is active again
  assert.deepEqual(moved.map((m) => m.id), ['a-1111']);
  assert.equal(log.mock.calls.length, 1);
  assert.ok(!existsSync(ws(notes, 'a-1111')) && existsSync(ws(notes, 'b-2222')) && existsSync(ws(notes, 'c-3333')));
  assert.deepEqual(migrateArchivedNotes([shared], () => false), []); // idempotent
  assert.ok(existsSync(join(ws(notes, '_archive'), 'a-1111')));
});

test('lintOpenItems: done word, duplicate leading id, age; no hit on [x] or [~]; empty file', () => {
  const now = new Date(2026, 11, 3, 12); // local noon: the age counts calendar days in local time
  assert.deepEqual(lintOpenItems('', now), []);
  assert.deepEqual(lintOpenItems('# Open items\n- [ ] 01-12-2026 fresh item\n', now), []);
  assert.match(lintOpenItems('- [ ] 02-12-2026 push is Verified in CI', now)[0], /^says done: push/);
  assert.match(lintOpenItems('- [ ] 02-12-2026 DONE', now)[0], /says done/);
  assert.match(lintOpenItems('- [ ] 02-12-2026 PR 4 merged', now)[0], /says done/);
  assert.match(lintOpenItems('- [ ] 02-12-2026 DONE green', now)[0], /says done/);
  assert.match(lintOpenItems('- [ ] 02-12-2026 verified 01-12-2026', now)[0], /says done/);
  assert.match(lintOpenItems('- [ ] 02-12-2026 verified: ran the suite', now)[0], /says done/);
  assert.deepEqual(lintOpenItems('- [ ] 02-12-2026 undone work and unverified bits', now), []);
  const dup = lintOpenItems('- [ ] 02-12-2026 ABC-123 fix a\n- [ ] 02-12-2026 ABC-123 fix b\n- [ ] 02-12-2026 ABC-124 other\n- [ ] 02-12-2026 #7 x\n- [ ] 02-12-2026 #7 y\n- [ ] 02-12-2026 PR 9 a\n- [ ] 02-12-2026 PR-9 b', now);
  assert.equal(dup.length, 6);
  assert.ok(dup.every((l) => l.startsWith('shares id:')));
  assert.match(lintOpenItems('- [ ] 25-11-2026 old', now)[0], /^older than 7 days: old/);
  assert.deepEqual(lintOpenItems('- [ ] 26-11-2026 exactly seven days', now), []);
  assert.match(lintOpenItems('- [ ] 2026-11-01 iso date', now)[0], /older than 7 days/);
  assert.match(lintOpenItems('- [ ] 01-01-2026 DONE and old', now)[0], /^says done, older than 7 days/);
  // Not a claim: a wait, a negation, a condition, a check or a question.
  for (const t of ['wait until PR 4 is merged', 'PR 4 is not merged yet', 'not merged yet', 'check the verified flag works', '(you) decide: done or drop?', 'is it done?', 'tell me when it is done', 'if merged, delete the branch', 'unverified bits and undone work',
    'deploy after PR 4 is merged', 'verify PR 3 is merged', 'confirm ABC-1 is merged', 'make sure the build is done before release', 'ensure tests are verified', 'retry before it is done', 'nothing is done for X', 'Done button styling', 'merged view in UI', 'verified-flag cleanup', 'merged upstream'])
    assert.deepEqual(lintOpenItems(`- [ ] 02-12-2026 ${t}`, now), [], t);
  assert.match(lintOpenItems('- [ ] 02-12-2026 PR 4 is merged', now)[0], /^says done/);
  // Plain words with a dash or digit are no ticket ids; a lower-case form is none either.
  const words = lintOpenItems('- [ ] 02-12-2026 Step-1 write it\n- [ ] 02-12-2026 Step-1 test it\n- [ ] 02-12-2026 UTF-8 fix a\n- [ ] 02-12-2026 UTF-8 fix b\n- [ ] 02-12-2026 GPT-4 a\n- [ ] 02-12-2026 GPT-4 b\n- [ ] 02-12-2026 HTTP-2 a\n- [ ] 02-12-2026 HTTP-2 b\n- [ ] 02-12-2026 RFC-9110 a\n- [ ] 02-12-2026 RFC-9110 b\n- [ ] 02-12-2026 ISO-8601 a\n- [ ] 02-12-2026 ISO-8601 b\n- [ ] 02-12-2026 SHA-256 a\n- [ ] 02-12-2026 SHA-256 b\n- [ ] 02-12-2026 TLS-1 a\n- [ ] 02-12-2026 TLS-1 b\n- [ ] 02-12-2026 SSL-3 a\n- [ ] 02-12-2026 SSL-3 b\n- [ ] 02-12-2026 IPV-6 a\n- [ ] 02-12-2026 IPV-6 b\n- [ ] 02-12-2026 CVE-2024 a\n- [ ] 02-12-2026 CVE-2024 b\n- [ ] 02-12-2026 abc-123 a\n- [ ] 02-12-2026 abc-123 b', now);
  assert.deepEqual(words, []);
  // (you) items wait on the user: never aged; a plain item of the same date is.
  assert.deepEqual(lintOpenItems('- [ ] 01-01-2026 (you) decide the name', now), []);
  assert.equal(lintOpenItems('- [ ] 01-01-2026 plain old', now).length, 1);
  const ignored = '- [x] ABC-1 merged verified 01-01-2026: ran tests\n- [x] ABC-1 again verified 01-01-2026: ran tests\n- [~] 01-01-2026 ABC-1 DONE (waiting on user)\n- [~] 01-01-2026 ABC-1 DONE (not verified)';
  assert.deepEqual(lintOpenItems(ignored, now), []);
});

test('lintOpenItems: age counts calendar days in local time (midnight edges, injected now)', () => {
  const old = (d: string) => lintOpenItems(`- [ ] ${d} item`, now);
  let now = new Date(2026, 11, 3, 0, 0, 0); // 7 calendar days after 26-11: not older
  assert.deepEqual(old('26-11-2026'), []);
  assert.equal(old('25-11-2026').length, 1);
  now = new Date(2026, 11, 3, 0, 0, 1); // one second past the 7-day mark is still day 7
  assert.deepEqual(old('26-11-2026'), []);
  now = new Date(2026, 11, 3, 23, 59, 59);
  assert.deepEqual(old('26-11-2026'), []);
  assert.equal(old('25-11-2026').length, 1);
  now = new Date(2026, 11, 4, 0, 0, 0); // the next calendar day: 8 days
  assert.equal(old('26-11-2026').length, 1);
  assert.deepEqual(old('2026-11-27'), []);
  assert.equal(lintOpenItems('- [ ] 26-11-2026 item', now.getTime()).length, 1);
});

test('lintOpenItems: 20k items stay fast (no quadratic id count)', () => {
  const text = Array.from({ length: 20_000 }, (_, i) => `- [ ] 02-12-2026 ABC-${i % 5000} item ${i}`).join('\n');
  const t0 = performance.now();
  const out = lintOpenItems(text, new Date(2026, 11, 3, 12));
  assert.equal(out.length, 20_000);
  assert.ok(performance.now() - t0 < 2000, `took ${performance.now() - t0} ms`);
});
