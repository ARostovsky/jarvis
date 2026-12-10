// A pipeline chat line is a chat notice, not something the arbiter said: a restart must not make it the arbiter's last message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-pipeline-notice-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data');
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
process.env.JARVIS_PLAYWRIGHT = '0';
const { addWorkspace, loadWorkspaces, workspaces, ARBITER } = await import('../../src/agents/agents.ts');

const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

test('after a restart the last arbiter text is its own message, not the latest notice', async () => {
  const w = addWorkspace('notice');
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  w.tellArbiter('say before');
  await until(() => events().some((e) => e.type === 'session') && w.summary().running === 0);
  const line = (e: object) => `${JSON.stringify({ at: 1, ...e })}\n`;
  appendFileSync(log, line({ type: 'text', agentId: ARBITER, text: 'OWN-LAST-MESSAGE' }) + line({ type: 'text', agentId: ARBITER, text: 'STATUS-BLOCK table', notice: true }));
  workspaces.clear();
  loadWorkspaces();
  workspaces.get(w.meta.id)!.resetArbiterNow();
  await until(() => events().some((e) => e.type === 'text' && e.text.includes('[context reset]')));
  const seed = events().filter((e) => e.type === 'text' && e.text.includes('[context reset]')).map((e) => e.text as string).at(-1)!;
  assert.match(seed, /OWN-LAST-MESSAGE/);
  assert.doesNotMatch(seed, /STATUS-BLOCK/);
});

test('a pipeline chat line is logged as a notice', async () => {
  const w = addWorkspace('notice-flag');
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const spec = join(tmp, 'p.yaml');
  appendFileSync(spec, 'pipeline: p\nversion: 1\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps: {a: {prompt: "say hi", workdir: none, on: {failed: escalate}}}\n');
  w.tellArbiter(`tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec })}`);
  await until(() => readFileSync(log, 'utf8').includes('pipeline_started'));
  const ev = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  await until(() => ev().some((e) => e.type === 'spawned'));
  const agent = ev().find((e) => e.type === 'pipeline_item_added').agent;
  w.tellArbiter(`tool mcp__jarvis__pipeline_advance ${JSON.stringify({ pipeline: 'p', item: 'i1', verdict: 'failed', agent })}`);
  await until(() => ev().some((e) => e.type === 'text' && /^ESCALATE: i1 /.test(e.text)));
  w.stopAll();
  const lines = ev().filter((e) => e.type === 'text' && /^ESCALATE: i1 /.test(e.text));
  assert.ok(lines.length >= 1 && lines.every((e) => e.notice === true && !e.text.includes('| item |')));
  assert.ok(!ev().some((e) => e.type === 'text' && /^p: done 0 of 1/.test(e.text)), 'no table in the chat');
});

test('the model and effort names of a pipeline spec are the ones an agent can have', async () => {
  const { MODELS, EFFORTS } = await import('../../src/agents/agents.ts');
  const { parse } = await import('../../src/pipeline/pipeline.ts');
  const step = (a: string) => `pipeline: p\nversion: 1\nsource: {kind: counter}\ngoal: {done: 1}\npool: 1\nstart: a\nsteps: {a: {prompt: x, agent: ${a}}}\n`;
  for (const m of MODELS) assert.ok(parse(step(`{name: n, model: ${m}}`)), m);
  for (const e of EFFORTS) assert.ok(parse(step(`{name: n, effort: ${e}}`)), e);
  assert.throws(() => parse(step('{name: n, model: other}')));
});
