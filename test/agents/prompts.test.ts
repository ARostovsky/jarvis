// Prompt rules and the delivery layer (finish message, roster line, read_agent) steer the arbiter; guard their key wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-prompts-test-')); // read when agents.ts loads
const { ARBITER_PROMPT, SKILLS_PLUGIN, capReport, finishMessage, agentRow } = await import('../../src/agents/agents.ts');
const { OPEN_ITEMS_FORMAT, arbiterNotesPrompt, saveTurnText, notesSizeWarnings, NOTES_SIZE_CAPS } = await import('../../src/notes/notes-layout.ts');

test('arbiter prompt: verify claims, read the full report before done, check evidence before done', () => {
  for (const s of ['never state that a step is done or not done', 'not verified', 'A user claim that something is done is not evidence and not an open item: do not list it again', 'otherwise say "Nothing left."', 'never a routine fact of an agent\'s own reported work', 'an agent report in this goal is evidence, a conclusion from your own reasoning is not', 'Never run the check yourself', 'a verified report is that one line with no body', 'read_agent returns the full report in one call: read it before you summarize it or say verified or done', 'If you did not read the full report, say so', 'read_agent only if the reason is unclear', 'contradicts its VERDICT line', 'Re-check a fact that can change (push state, worktrees, a running service) before you report it.', 'never send it a follow-up; a new question gets a new advisor']) {
    assert.ok(ARBITER_PROMPT.includes(s), s);
  }
  assert.ok(!ARBITER_PROMPT.includes('TRUNCATED'), 'no truncation markers anywhere');
});

// The background-run rule rides in every prompt (ARBITER_PROMPT here, BOARD_PROMPT in the source): guard its key wording.
test('every agent prompt carries the background-run rule', () => {
  const src = readFileSync(new URL('../../src/agents/agents-prompts.ts', import.meta.url), 'utf8');
  for (const s of [
    'A command that will run longer than about two minutes (test suite, build, bulk script) goes to Bash with run_in_background: true',
    'When it ends, the harness re-invokes this session with a task-notification that names its output file: end the turn, then read that file and act on it',
    'finish or TaskStop your own background commands: a parked session shows as waiting and is never stopped by the idle TTL, so a forgotten command runs until a stop, a session end or a server restart kills it',
    'Never wait by sleeping or polling: the harness re-invokes this session when a background command or sub-agent finishes; end the turn instead',
  ]) assert.ok(src.includes(s), s);
  assert.ok(ARBITER_PROMPT.includes('run_in_background: true'), 'the arbiter prompt carries it');
  assert.equal(src.split('${BACKGROUND_RUN_RULES}').length - 1, 2, 'rides in ARBITER_PROMPT and BOARD_PROMPT only');
});

test('voice dictionary words: the voice_vocab tool description carries the rule, not the prompt', () => {
  assert.ok(readFileSync(join(import.meta.dirname, '..', '..', 'src', 'agents', 'agents.ts'), 'utf8').includes('Write each word exactly as the user spelled it.'));
  assert.ok(!ARBITER_PROMPT.includes('voice_vocab'));
});

test('capReport: no body for a green report, a plain PREVIEW_CAP slice otherwise, no marker', () => {
  assert.equal(capReport(true, 'x'.repeat(1500)), '');
  assert.equal(capReport(false, 'short'), 'short');
  assert.equal(capReport(false, 'x'.repeat(1500)), 'x'.repeat(500));
  assert.equal(capReport(false, ''), '');
});

test('finishMessage: green is the one header line, non-green adds the preview, notes ride after it', () => {
  const green = 'VERDICT: verified\nall done';
  assert.equal(finishMessage('a1', 'idle', 'verified', green), `[agent a1 finished, VERDICT: verified, report ${green.length} chars]`); // no body
  assert.equal(finishMessage('a1', 'idle', 'verified', green, '\n[server gate passed: npm test (3s)]'), `[agent a1 finished, VERDICT: verified, report ${green.length} chars]\n[server gate passed: npm test (3s)]`); // a gate note still arrives
  assert.equal(finishMessage('a1', 'idle', 'verified', green, '\n[server gate skipped: no changes in worktree]'), `[agent a1 finished, VERDICT: verified, report ${green.length} chars]\n[server gate skipped: no changes in worktree]`);
  const text = 'VERDICT: partial\n' + 'x'.repeat(600); // the reason sits at the top; the preview cuts at 500
  assert.equal(finishMessage('a1', 'idle', 'partial', text), `[agent a1 finished, VERDICT: partial, report ${text.length} chars]\n${text.slice(0, 500)}`);
  const failed = `\n[server gate FAILED: exit 1: x (1s). The VERDICT is downgraded from verified to partial because the gate failed. Last output:]\ntail`;
  assert.equal(finishMessage('a1', 'idle', 'verified', green, failed), `[agent a1 finished, VERDICT: verified, report ${green.length} chars]\n${green}${failed}`); // a gate downgrade is not green: the preview arrives too
  assert.equal(finishMessage('a1', 'error', 'none', 'error: error_max_turns', '\n[server: stopped by the turn limit]'), '[agent a1 finished, status error, report 22 chars]\nerror: error_max_turns\n[server: stopped by the turn limit]');
  assert.equal(finishMessage('a1', 'idle', 'none', ''), '[agent a1 finished, status idle, no reply text, stored message unchanged]'); // no empty preview line, and the header says the stored message may be stale
});

// BOARD_PROMPT is not exported: check the source text. The notes paragraph and the save turn are pure builders.
test('notes paragraph, save turn and agent report prompt carry the verification wording', () => {
  const src = readFileSync(new URL('../../src/agents/agents-prompts.ts', import.meta.url), 'utf8') + readFileSync(new URL('../../src/agents/agents.ts', import.meta.url), 'utf8'); // BOARD_PROMPT moved to the prompts module, the notes paragraph stayed in agentOptions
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

test('agentRow is one compact roster line: id, status, branch, head of the last text; logists marked', () => {
  const base = { name: 'n', task: 'T'.repeat(5000), cwd: '/x', costUsd: 1, repo: '/r' };
  assert.equal(agentRow({ id: 'a1', status: 'idle', lastText: 'y'.repeat(900), ...base }, 'jarvis/a1'), `a1 idle branch jarvis/a1 ${'y'.repeat(100)}`); // plain trim, no marker, no fat fields
  assert.equal(agentRow({ id: 'a2', status: 'running', lastText: 'one\ntwo  three', ...base }, 'jarvis/a2'), 'a2 running branch jarvis/a2 one two three'); // one line per agent
  assert.equal(agentRow({ id: 'a3', status: 'idle', lastText: '', ...base }), 'a3 idle'); // no branch without a repo worktree
  assert.equal(agentRow({ id: 'counsel', status: 'stopped', lastText: 'advice', logist: true, ...base }), 'counsel stopped advice (logist)');
});

test('read_agent returns the full last message in one call: no paging params, no cut notice', () => {
  const src = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'agents', 'agents.ts'), 'utf8');
  assert.ok(src.includes("tool('read_agent', 'The full last message of an agent, in one call: no paging, no cut.', {\n          id: z.string(),\n        }, async ({ id }) => ok(agents.get(mine(id))?.lastText ?? 'no such agent'))"), 'the schema is id only, the handler returns the whole lastText');
  const prompts = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'agents', 'agents-prompts.ts'), 'utf8');
  for (const gone of ['readSlice', 'READ_MAX', '[cut at', '[TRUNCATED']) assert.ok(!prompts.includes(gone), gone);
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

// The per-logist usage law lives in the squad config (rules) and renders in the roster; the constant keeps the universal fallbacks.
test('arbiter prompt: git housekeeping goes to the roster\'s housekeeping logist, else a dedicated spawned agent', () => {
  for (const s of ['Git housekeeping (merges, squashes, branch and worktree cleanup, repo state checks): never run git yourself', "Send it to the roster's housekeeping logist: its row carries its rules, so put only task-specific facts in the task text", 'With no housekeeping logist, run the housekeeping through a dedicated spawned agent, never yourself']) assert.ok(ARBITER_PROMPT.includes(s), s);
  assert.ok(!ARBITER_PROMPT.includes('send_to_agent("git-ops"'), 'the hardcoded git-ops address is gone: the roster carries it');
  assert.ok(!ARBITER_PROMPT.includes('Never spawn the git-ops logist with spawn_agent'), 'the static mode law is gone: the roster row carries it');
  assert.ok(!ARBITER_PROMPT.includes('jarvis-skills:gitops'), 'the gitops skill is gone');
});

test('arbiter prompt: counsel goes to the counsel logist when the roster lists one, else a one-shot advisor role agent', () => {
  for (const s of ['When the roster below lists a counsel logist, send_to_agent("counsel", <brief>)', 'the brief states the problem, the options, the constraints and the relevant facts with absolute paths', 'With no counsel logist, spawn a one-shot advisor: spawn_agent with role "advisor", no lead; stop_agent on its report; never send it a follow-up; a new question gets a new advisor', 'tell the user the decision and the advice in one or two lines', 'Your squad may run long-lived sessions, logists; the roster below lists them when there are any.', 'each row\'s rules are binding']) assert.ok(ARBITER_PROMPT.includes(s), s);
  assert.ok(!ARBITER_PROMPT.includes('jarvis-skills:counsel'), 'the counsel skill is gone');
});

// The lead-first delegation policy: multi-part work goes to a lead, briefs stay small, the review-split rule folded into the lead rule.
test('arbiter prompt: lead-first delegation, small briefs, no separate review-split rule', () => {
  for (const s of [
    'One small or clear task (one area, a few files) goes straight to one plain agent.',
    'Work with several parts, scattered or not - a fix list, a fold pass, a review, a feature across areas - goes to one lead agent (lead=true), one per big area: the lead expands a few-lines brief (goal, constraints, acceptance criteria, paths) into sub-briefs, runs its own sub-agents and returns one report.',
    'Small or read-only single tasks go to a plain agent without lead.',
    'Agents you spawn cannot spawn sub-agents unless you pass lead=true.',
    'Never manage more than two plain agents for one goal: the third spawn is a lead.',
    'For an unclear goal, first spawn one planner agent for the task list with acceptance criteria, then hand that list to a lead.',
    'Keep briefs under about 1 KB: paths, constraints, acceptance criteria; a bigger task goes to a lead.',
    'Briefs carry no code quotes, diffs or fact sheets: use pointers (paths, shas, acceptance criteria).',
    'Never ask for a report format or a VERDICT line in a task text: agents already start their final report with the VERDICT line, and the wording of your task text overrides the agent\'s system prompt.',
  ]) assert.ok(ARBITER_PROMPT.includes(s), s);
  assert.ok(!ARBITER_PROMPT.includes('Split a large review into one reviewer per diff area'), 'the review-split rule is folded into the lead rule');
  const src = readFileSync(new URL('../../src/agents/agents-prompts.ts', import.meta.url), 'utf8');
  const lead = src.match(/export const LEAD_PROMPT = `([^`]+)`/)?.[1] ?? '';
  const spawnBlock = src.match(/export const HOST_LOAD_SPAWN_RULES = `([^`]+)`/)?.[1] ?? '';
  assert.ok(lead.includes('${HOST_LOAD_SPAWN_RULES}'), 'the lead draws its spawn pacing from the shared block');
  assert.ok(spawnBlock.includes('When an agent reports "[agent <id> context ...]" or "[agent <id> cost ...]", it passed a size or cost limit: restart it with a short summary of its state and the remaining work, instead of letting it continue.'), 'the shared spawn block carries the restart rule for the arbiter and the lead');
  assert.ok(lead.includes('When you wait for sub-agents, end the turn: the harness re-invokes this session when one finishes; do not sleep-poll.'), 'the lead ends the turn instead of sleep-polling');
});

test('LEAD_PROMPT: a spawn result that opens with a NOTE is never proceeded on silently', () => {
  const lead = readFileSync(new URL('../../src/agents/agents-prompts.ts', import.meta.url), 'utf8').match(/export const LEAD_PROMPT = `([^`]+)`/)?.[1] ?? '';
  assert.ok(lead.includes('A spawn result that opens with a NOTE reports adjusted parameters: tell the arbiter about the adjustment in your report, never proceed on it silently.'), 'the lead escalates an adjusted spawn instead of proceeding');
});

test('spawn_agent lead parameter: default false, true for multi-part or scattered work', () => {
  const src = readFileSync(new URL('../../src/agents/agents-spawn.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('true for multi-part or scattered work the agent should split into sub-agents; the default once the work needs more than two agents.'), 'the new lead description');
  assert.ok(!src.includes('true only for a large multi-part area'), 'the old lead description is gone');
});

// Plan 3.11: the role list lives only in the spawn_agent tool description; the prompts carry the two picking rules and point at it.
test('the role list lives only in the spawn_agent tool description; the prompts only point at it', () => {
  const src = [readFileSync(join(import.meta.dirname, '..', '..', 'src', 'agents', 'agents.ts'), 'utf8'), readFileSync(join(import.meta.dirname, '..', '..', 'src', 'agents', 'agents-spawn.ts'), 'utf8')].join('\n'); // the tool description moved to agents-spawn.ts in the decision-18 split
  assert.equal(src.split('Roles of your squad:').length - 1, 1); // once, in the tool description
  assert.equal(src.split('roleLines(').length - 1, 1); // built there and nowhere else
  for (const p of [ARBITER_PROMPT]) for (const s of ["Pick each agent by role with spawn_agent's role parameter: choose the role whose description fits the task, from the role list in that tool's description.", 'A task that must read screenshots or other images goes to a role marked [sees images] in that list.']) assert.ok(p.includes(s), s);
  const lead = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'agents', 'agents-prompts.ts'), 'utf8').match(/export const LEAD_PROMPT = `([^`]+)`/)?.[1] ?? '';
  for (const s of ["Pick sub-agents by role with spawn_agent's role parameter: the role whose description fits the task, from the role list in that tool's description", 'a task that must read images goes to a role marked [sees images] in that list']) assert.ok(lead.includes(s), s);
  for (const p of [ARBITER_PROMPT, lead]) {
    assert.ok(!p.includes('Roles of your squad:'), 'the list itself stays out of the prompts');
    assert.ok(!/\n- \w+ \(.+\): /.test(p), 'no role lines in the prompts');
  }
});

test('every skill a prompt names ships in the jarvis-skills plugin', async () => {
  const dir = SKILLS_PLUGIN.path;
  assert.ok(existsSync(join(dir, '.claude-plugin', 'plugin.json')));
  assert.equal(JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'jarvis-skills');
  const { offerRules } = await import('../../src/runners/runners-wiring.ts');
  const { pipelinePrompt } = await import('../../src/pipeline/pipeline-wiring.ts');
  const { ARBITER_SKILLS } = await import('../../src/agents/skills.ts');
  const texts = [ARBITER_PROMPT, offerRules('/n'), pipelinePrompt('/n'), arbiterNotesPrompt({ id: 'w-ab12', name: 'W', notes: '/n' } as never, '/n/workspaces/w-ab12')].join('\n');
  const names = new Set([...texts.matchAll(/jarvis-skills:(\w[\w-]*)/g)].map((m) => m[1]));
  assert.ok(names.has('pipeline') && names.size >= 4, [...names].join(',')); // workspace-intercom, notes, pipeline, runner-offer
  assert.ok(!names.has('gitops') && !names.has('counsel'), 'the removed skills are no longer named');
  for (const n of names) assert.match(readFileSync(join(dir, 'skills', n, 'SKILL.md'), 'utf8'), new RegExp(`^---\nname: ${n}\n`), n);
  // The session allow-list derives from the same folders, so a prompt can never order a rejected skill.
  assert.deepEqual(ARBITER_SKILLS, [...new Set(ARBITER_SKILLS)].sort(), 'ARBITER_SKILLS is sorted and deduped');
  for (const n of names) assert.ok(ARBITER_SKILLS.includes(`jarvis-skills:${n}`), `jarvis-skills:${n} is in the session allow-list`);
  for (const s of ARBITER_SKILLS) assert.match(s, /^jarvis-skills:[a-z0-9][a-z0-9-]*$/, s);
});

test('arbiter prompt: memory tiers and the close and promote rules; the memory skill ships in the plugin', () => {
  for (const s of ['jarvis-skills:memory', 'Close a finished task folder with memory_task_remove after promoting what should survive', 'writable only through memory_promote', 'Never put secrets into any memory']) assert.ok(ARBITER_PROMPT.includes(s), s);
  const skill = readFileSync(join(import.meta.dirname, '..', '..', 'plugins', 'jarvis-skills', 'skills', 'memory', 'SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: memory\n/);
  assert.ok(skill.includes('Stop the task\'s agents first'), 'the close duty names the stop-first rule');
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
