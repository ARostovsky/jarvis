// Prompt rules and the report truncation marker steer the arbiter; guard their key wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-prompts-test-')); // read when agents.ts loads
const { ARBITER_PROMPT, SKILLS_PLUGIN, rolePrompt, capReport, agentRow, readSlice } = await import('../../src/agents/agents.ts');
const { OPEN_ITEMS_FORMAT, arbiterNotesPrompt, saveTurnText, notesSizeWarnings, NOTES_SIZE_CAPS } = await import('../../src/notes/notes-layout.ts');

test('arbiter prompt: verify claims, read truncated reports, check evidence before done', () => {
  for (const s of ['never state that a step is done or not done', 'not verified', 'A user claim that something is done is not evidence and not an open item: do not list it again', 'otherwise say "Nothing left."', 'never a routine fact of an agent\'s own reported work', 'An agent report in this goal is evidence', 'Never run the check yourself', 'and the body agrees', 'or the report is TRUNCATED', 'read_agent it before you route', 'contradicts its VERDICT line', 'Re-check a fact that can change (push state, worktrees, a running service) before you report it.', 'Advisor brief: no preference or conclusion; stop_agent on its report; never send it a follow-up.']) {
    assert.ok(ARBITER_PROMPT.includes(s), s);
  }
});

test('voice dictionary words: the voice_vocab tool description carries the rule, not the prompt', () => {
  assert.ok(readFileSync(join(import.meta.dirname, '..', '..', 'src', 'agents', 'agents.ts'), 'utf8').includes('Write each word exactly as the user spelled it.'));
  assert.ok(!ARBITER_PROMPT.includes('voice_vocab'));
});

test('capReport marks a cut report loudly and leaves a short one alone', () => {
  assert.equal(capReport('a1', 'short'), 'short');
  const out = capReport('a1', 'x'.repeat(1500));
  assert.match(out, /\[TRUNCATED at 1000 of 1500 chars, open items and caveats may be cut: call read_agent\("a1"\) before you rely on this report\]$/);
});

// BOARD_PROMPT is not exported: check the source text. The notes paragraph and the save turn are pure builders.
test('notes paragraph, save turn and agent report prompt carry the verification wording', () => {
  const src = readFileSync(new URL('../../src/agents/agents.ts', import.meta.url), 'utf8');
  for (const s of [
    'Do not re-run a check whose result is already in your brief or this turn, unless the brief asks you to verify it or you changed code since.',
    'Read only the sections your task names, not all notes. Never paste long text into README.md, CLAUDE.md, access.md or decisions.md',
    'Then give at most 5 lines: first anything still open or unverified, then what changed (paths, branch) and the reason for partial or failed.',
  ]) assert.ok(src.includes(s), s);
  const wsDir = '/n/workspaces/w-ab12';
  const p = arbiterNotesPrompt({ id: 'w-ab12', name: 'W', notes: '/n' } as never, wsDir);
  for (const s of [
    "At session start and after a reset, treat every '[ ]' item as not verified: keep its '[ ]' state, and verify it before you report or act on it. Never drop an item you did not verify, unless the user says it is done.",
    "pass only the sections it needs by path and heading (for example 'read /n/CLAUDE.md, section Voice'), never 'read all notes files' or the whole notes folder",
    'invoke the skill "jarvis-skills:notes"',
    'Never list a \'[~]\' item in an "Anything left?" answer unless the current goal cannot continue without it or the user asks about it.',
    'Before you read or edit open-items.md, the journal, README.md, CLAUDE.md, access.md or decisions.md in the notes folder, answer "anything left?", when the user says an item is done, and when a goal is done',
  ]) assert.ok(p.includes(s), s);
  const skills = readFileSync(join(import.meta.dirname, '..', '..', 'plugins', 'jarvis-skills', 'skills', 'notes', 'SKILL.md'), 'utf8');
  for (const s of [
    "Date every open item. Write what the user did in the journal, in past tense with its source ('user said on <DD-MM-YYYY>: pushed'). Never keep it as an open item.",
    "Do not re-check a '[~]' item unless you list it.",
    "in that same turn remove it from open-items.md and write one line in today's journal, journal/YYYY-MM-DD.md in your own files folder: 'user said on <DD-MM-YYYY>: pushed'.",
    'Never list a \'[~]\' item in an "Anything left?" answer, not even as "parked" or "waiting on you", and do not say that you left it out. List it only if the current goal cannot continue without it, or the user asks about it;',
    "When you remove a '[x]' line, keep one dated journal line per removed item.",
    'Do not re-check a verified fact that cannot change (a sha is in origin/main, a branch is deleted). Re-check a fact that can change (push state, worktrees, a running service) before you report it.',
    'Add a line only if it is durable, project-wide and prevents a mistake that would repeat',
    'First merge it into or replace an existing line. Never add one-off incident, run or PR details: they go to decisions.md or the journal.',
    'Keep CLAUDE.md small, about 40 lines or 6 KB; when it is over that, shorten or delete lines before you add one.',
    'README.md and access.md stay under about 10 KB, decisions.md is append-only but nobody reads it in full.',
  ]) assert.ok(skills.includes(s), s);
  for (const kind of ['forced', 'auto'] as const) assert.ok(saveTurnText(kind, wsDir, 160_000).includes(OPEN_ITEMS_FORMAT));
});

test('agentRow has no task and a short lastText', () => {
  const row = agentRow({ id: 'a1', name: 'n', task: 'T'.repeat(5000), cwd: '/x', status: 'idle', lastText: 'y'.repeat(900), costUsd: 1 });
  assert.equal('task' in row, false);
  assert.equal('cwd' in row, false);
  assert.equal(row.lastText.length, 200);
  assert.equal(agentRow({ id: 'a2', name: 'n', task: '', cwd: '', status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter', lead: true, model: 'opus' }).lead, true);
});

test('readSlice pages a long text with a cut notice and the pages join to the original', () => {
  const text = 'abcdefghij'.repeat(1000);
  const first = readSlice('a1', text);
  assert.match(first, /\[cut at 4000 of 10000 chars: call read_agent\("a1", offset=4000\) for the rest\]$/);
  assert.equal(readSlice('a1', 'short'), 'short');
  assert.equal(readSlice('a1', 'short', 9), 'offset 9 past end (5 chars)');
  let got = '', off = 0;
  for (;;) { const p = readSlice('a1', text, off); const cut = p.indexOf('\n… [cut at'); got += cut < 0 ? p : p.slice(0, cut); if (cut < 0) break; off += 4000; }
  assert.equal(got, text);
});

test('notesSizeWarnings warns over the caps, never edits, and reaches the arbiter prompt', () => {
  const d = mkdtempSync(join(tmpdir(), 'notes-caps-'));
  try {
    assert.deepEqual(notesSizeWarnings(d), []);
    writeFileSync(join(d, 'CLAUDE.md'), 'x'.repeat(NOTES_SIZE_CAPS['CLAUDE.md'] + 1));
    writeFileSync(join(d, 'README.md'), 'x'.repeat(NOTES_SIZE_CAPS['README.md']));
    writeFileSync(join(d, 'access.md'), 'x'.repeat(NOTES_SIZE_CAPS['access.md'] + 1));
    const w = notesSizeWarnings(d);
    assert.equal(w.length, 2);
    assert.match(w[0], /^CLAUDE\.md is 6 KB, over 6 KB$/);
    assert.match(w[1], /^access\.md/);
    assert.equal(readFileSync(join(d, 'CLAUDE.md'), 'utf8').length, NOTES_SIZE_CAPS['CLAUDE.md'] + 1);
    const warn = console.warn; console.warn = () => {};
    try { assert.match(arbiterNotesPrompt({ id: 'w-ab12', name: 'W', notes: d } as never, `${d}/workspaces/w-ab12`), /Size warning: CLAUDE\.md .*; access\.md .*\. Shorten them before you add anything\./); } finally { console.warn = warn; }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('arbiter prompt: files for the user are absolute paths in backticks, saved in the workspace shared folder', () => {
  for (const s of ['as its full absolute path in backticks, one per line', 'never relative paths', 'also from agent reports', 'never into ~/Documents', 'copy it there too (never overwrite, add a suffix)']) {
    assert.ok(ARBITER_PROMPT.includes(s), s);
  }
});

test('arbiter prompt: git housekeeping goes through the gitops skill to one reused git-ops agent whose id is kept in status.md', () => {
  assert.ok(ARBITER_PROMPT.includes('invoke the skill "jarvis-skills:gitops"'));
  const skill = readFileSync(join(import.meta.dirname, '..', '..', 'plugins', 'jarvis-skills', 'skills', 'gitops', 'SKILL.md'), 'utf8');
  for (const s of ['named "git-ops"', 'model sonnet, effort low, repo = the project', 'Do not spawn a new agent per task', 'Record its id in status.md', 'templates/agents/git-ops.md']) assert.ok(skill.includes(s), s);
});

test('every skill a prompt names ships in the jarvis-skills plugin', async () => {
  const dir = SKILLS_PLUGIN.path;
  assert.ok(existsSync(join(dir, '.claude-plugin', 'plugin.json')));
  assert.equal(JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'jarvis-skills');
  const { offerRules } = await import('../../src/runners/runners-wiring.ts');
  const { pipelinePrompt } = await import('../../src/pipeline/pipeline-wiring.ts');
  const texts = [ARBITER_PROMPT, offerRules('/n'), pipelinePrompt('/n'), arbiterNotesPrompt({ id: 'w-ab12', name: 'W', notes: '/n' } as never, '/n/workspaces/w-ab12')].join('\n');
  const names = new Set([...texts.matchAll(/jarvis-skills:(\w[\w-]*)/g)].map((m) => m[1]));
  assert.ok(names.has('pipeline') && names.size >= 6, [...names].join(','));
  for (const n of names) assert.match(readFileSync(join(dir, 'skills', n, 'SKILL.md'), 'utf8'), new RegExp(`^---\nname: ${n}\n`), n);
});

test('the arbiter prompt gives the path of the pipeline-authoring skill, which exists, but only with a notes folder', async () => {
  const { pipelinePrompt } = await import('../../src/pipeline/pipeline-wiring.ts');
  const path = join(import.meta.dirname, '..', '..', 'templates', 'pipelines', 'SKILL.md');
  assert.ok(pipelinePrompt('/n').includes(`Read and follow ${path}.`), path);
  assert.ok(!pipelinePrompt().includes('SKILL.md'), 'a workspace without a notes folder gets no skill path');
  assert.ok(!pipelinePrompt().includes('To suggest or write a pipeline'), 'a workspace without a notes folder gets no spec-writing instructions');
  assert.ok(pipelinePrompt('/n').split(/(?<=\.) /).length <= 7);
  assert.match(readFileSync(path, 'utf8'), /^---\nname: pipeline\n/);
  assert.match(readFileSync(join(SKILLS_PLUGIN.path, 'skills', 'pipeline', 'SKILL.md'), 'utf8'), /Read and follow `<jarvis repo>\/templates\/pipelines\/SKILL\.md`/);
});

test('git-ops role prompt: carries the key rules and is attached by agent name', () => {
  const root = join(import.meta.dirname, '..', '..');
  const t = readFileSync(join(root, 'templates', 'agents', 'git-ops.md'), 'utf8');
  for (const s of ['Never push without the user\'s explicit word', 'backup branch', 'Never delete your own worktree']) assert.ok(t.includes(s), s);
  assert.equal(rolePrompt('Git-Ops'), t.trim());
  assert.ok(!t.includes('VERDICT'));
});

test('role prompts: advisor and reviewer load, unknown names and missing templates give none', () => {
  assert.match(rolePrompt('advisor')!, /150 words/);
  assert.match(rolePrompt('reviewer')!, /file:line/);
  assert.equal(rolePrompt('coder'), undefined);
  assert.equal(rolePrompt('advisor', join(tmpdir(), 'no-such-root')), undefined);
});
