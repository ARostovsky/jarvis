// JARVIS_WORKSPACE_COST_CEILING_USD=0 turns the ceiling off: no refusal and no warning, however high the total. Own file: the value is read once per process.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-ceiling-off-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data');
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
process.env.JARVIS_PLAYWRIGHT = '0';
process.env.JARVIS_WORKSPACE_COST_CEILING_USD = '0';
const { addWorkspace, loadWorkspaces, workspaces, ARBITER } = await import('../../src/agents/agents.ts');

const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

test('with the ceiling at 0 a workspace far above 50 still spawns and gets no warning', async () => {
  const w = addWorkspace('off');
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const line = (e: object) => `${JSON.stringify({ at: 1, ...e })}\n`;
  appendFileSync(log, line({ type: 'spawned', agent: { id: 'old', name: 'old', task: '', cwd: tmp, status: 'idle', lastText: '', costUsd: 0, parentId: ARBITER } }) + line({ type: 'result', agentId: 'old', costUsd: 5000 }));
  workspaces.clear();
  loadWorkspaces();
  const v = workspaces.get(w.meta.id)!;
  assert.equal(v.summary().costUsd, 5000);
  v.sendToAgent(ARBITER, 'tool mcp__jarvis__spawn_agent {"name":"late","task":"cost 6000\\nsay hi"}\nresult', 'system');
  await until(() => events().some((e) => e.type === 'spawned' && e.agent.name === 'late'));
  await until(() => v.summary().costUsd === 11000 && v.summary().running === 0); // the new agent's result crossed every default
  assert.equal(events().some((e) => e.type === 'text' && /ceiling reached/.test(e.text)), false);
  assert.equal(events().filter((e) => e.type === 'routed' && /^\[workspace cost /.test(e.text)).length, 0);
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
