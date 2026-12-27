// agentPrompt (GET /api/agent-prompt): the composed prompt is byte-equal to the append the session start
// really sent, for the arbiter and for a role agent; an unknown id answers nothing (the route 404s).
// The capture itself: the sent_prompt event holds the sent bytes, and the route serves them across state
// drift instead of a fresh recomposition (the recomposition stays the fallback for pre-capture agents).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeSquadsFile } from '../../e2e/write-squads-file.ts';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-agent-prompt-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
writeSquadsFile(process.env.XDG_DATA_HOME); // the test squad with the coder role: a plain library import never creates the template file
const { addWorkspace, workspaces, ARBITER } = await import('../../src/agents/agents.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };
// The append of the latest `option systemPrompt` line the fake session printed.
const appendOf = (ws: string, id: string): string | undefined => {
  const e = log(ws).filter((x) => x.type === 'text' && x.agentId === id && /^systemPrompt=/.test(x.text)).at(-1);
  return e ? JSON.parse(e.text.slice('systemPrompt='.length)).append as string : undefined;
};
// One turn through the agent's session; waits for its result so the log is settled.
async function turn(w: ReturnType<typeof addWorkspace>, id: string, text: string) {
  const before = log(w.meta.id).length;
  await w.sendToAgent(id, text, 'user');
  await until(() => log(w.meta.id).slice(before).some((e) => e.type === 'result' && e.agentId === id));
}

test('byte-equal to the append the session start sent: the arbiter and a role agent', async () => {
  const w = addWorkspace('prompt');
  await turn(w, ARBITER, 'option systemPrompt\nresult');
  assert.equal(w.agentPrompt(ARBITER), appendOf(w.meta.id, ARBITER)); // the full jarvis prompt, verbatim
  assert.match(w.agentPrompt(ARBITER)!, /You are Jarvis/);

  await w.tellArbiter(`tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'role help', role: 'coder', task: 'say hi' })}\nresult`);
  const spawned = () => log(w.meta.id).find((e) => e.type === 'spawned' && e.agent.name === 'role help');
  await until(spawned);
  const id = spawned().agent.id;
  await turn(w, id, 'option systemPrompt\nresult');
  assert.equal(w.agentPrompt(id), appendOf(w.meta.id, id)); // role wrapper + the coder step prompt, verbatim
  assert.notEqual(w.agentPrompt(id), w.agentPrompt(ARBITER));
});

test('the sent_prompt capture: byte-equal to the append the session printed, served across drift', async () => {
  const w = addWorkspace('sent');
  await turn(w, ARBITER, 'option systemPrompt\nresult');
  const sentOf = (id: string) => log(w.meta.id).filter((e) => e.type === 'sent_prompt' && e.agentId === id).at(-1);
  assert.equal(sentOf(ARBITER)?.text, appendOf(w.meta.id, ARBITER)); // captured byte-equal to what the session printed
  assert.equal(w.agentPrompt(ARBITER), sentOf(ARBITER)!.text);

  await w.tellArbiter(`tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'role sent', role: 'coder', task: 'say hi' })}\nresult`);
  const spawned = () => log(w.meta.id).find((e) => e.type === 'spawned' && e.agent.name === 'role sent');
  await until(spawned);
  const id = spawned().agent.id;
  await until(() => sentOf(id) !== undefined); // the spawn's own task delivery starts the session: captured at once
  await turn(w, id, 'option systemPrompt\nresult');
  assert.equal(sentOf(id)?.text, appendOf(w.meta.id, id)); // captured byte-equal to what the session printed
  assert.equal(w.agentPrompt(id), sentOf(id)!.text);

  // Drift: a login context prompt lands after the session start, so a recomposition would differ; the
  // route keeps serving the sent bytes.
  writeSquadsFile(process.env.XDG_DATA_HOME!, { contextPrompts: { '@login': 'CONTEXT LINE added after the send.' } });
  assert.ok(w.agentPrompt(id)!.includes('CONTEXT LINE') === false);
  assert.equal(w.agentPrompt(id), sentOf(id)!.text);
});

test('an unknown agent id answers nothing (the route 404s)', () => {
  const w = [...workspaces.values()].find((x) => x.meta.name === 'prompt')!;
  assert.equal(w.agentPrompt('nobody'), undefined);
});

// The fake sessions keep the process alive: end it once the report is out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
