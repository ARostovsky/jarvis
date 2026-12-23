// JARVIS_MEMORY=0 (set before agents.ts loads): no memory settings keys, no memory tools and no memory prompt lines, today's behavior.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-memory-off-test-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
process.env.JARVIS_MEMORY = '0';
const { addWorkspace, ARBITER } = await import('../../src/agents/agents.ts');
const { ARBITER_PROMPT } = await import('../../src/agents/agents-prompts.ts');

const log = (id: string): any[] => readFileSync(join(tmp, 'data', 'jarvis', 'workspaces', id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const texts = (id: string) => log(id).filter((e) => e.type === 'text' && e.agentId === ARBITER).map((e) => e.text as string);
const until = async (f: () => boolean, n = 400) => { for (let i = 0; i < n && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

test('JARVIS_MEMORY=0: no memory settings in the session, no memory tool in the MCP server', async () => {
  const w = addWorkspace('mem off'), id = w.meta.id;
  w.tellArbiter('option settings\ntool mcp__jarvis__memory_promote {"file":"/x.md","to":"workspace"}\nresult');
  await until(() => texts(id).some((t) => t.startsWith('settings=')) && texts(id).some((t) => t.includes('memory_promote')));
  const s = JSON.parse(texts(id).find((t) => t.startsWith('settings='))!.slice('settings='.length));
  assert.ok(!('autoMemoryEnabled' in s), 'no auto-memory enable key');
  assert.ok(!('autoMemoryDirectory' in s), 'no auto-memory directory key');
  const toolResult = texts(id).find((t) => t.includes('memory_promote'))!;
  assert.match(toolResult, /unknown tool|not found|error/i, 'the memory tool must not exist when memory is off');
});

test('JARVIS_MEMORY=0: no memory prompt line and no memory tool in allowedTools', async () => {
  for (const s of ['memory folder', 'memory_promote', 'memory_task_remove', 'Global memory index', 'jarvis-skills:memory', 'Never put secrets into any memory']) {
    assert.ok(!ARBITER_PROMPT.includes(s), `no memory line may remain: "${s}"`);
  }
  const w = addWorkspace('mem off tools'), id = w.meta.id;
  w.tellArbiter('option allowedTools\nresult');
  await until(() => texts(id).some((t) => t.startsWith('allowedTools=')));
  const tools = JSON.parse(texts(id).find((t) => t.startsWith('allowedTools='))!.slice('allowedTools='.length));
  assert.ok(!(tools as string[]).some((t) => t.startsWith('mcp__jarvis__memory_')), 'the arbiter allowed list carries no memory tool when memory is off');
});

after(() => void setTimeout(() => process.exit(process.exitCode), 300));
