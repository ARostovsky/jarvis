// Every jarvis SDK session joins the machine-global harness session registry (cc-socks): its title must name the
// workspace and agent, and the harness peer tools must stay out of the session, so cross-session traffic goes
// through the jarvis buses (send_to_agent, tell_workspace) only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-attrib-test-')); // read when agents.ts loads
const { sessionTitle, HARNESS_PEER_TOOLS, createWorkspace } = await import('../../src/agents/agents.ts');
const { BUILTIN_TOOL_NAMES } = await import('@anthropic-ai/claude-agent-sdk');

test('session title names the workspace and the agent it belongs to', () => {
  assert.equal(sessionTitle('w-ab12', 'a1', 'Bug hunt'), 'jarvis w-ab12/a1 Bug hunt');
});

test('the disallowed harness peer tools are real built-ins, and not the jarvis board tools', () => {
  assert.deepEqual([...HARNESS_PEER_TOOLS], ['SendMessage', 'ListAgents']);
  for (const t of HARNESS_PEER_TOOLS) assert.ok((BUILTIN_TOOL_NAMES as readonly string[]).includes(t), `${t} must be a harness built-in`);
  assert.ok(!HARNESS_PEER_TOOLS.some((t) => t.startsWith('mcp__jarvis__')), 'jarvis board tools are a different, allowed bus');
});

test('arbiter options carry the registry title and the disallow of subagents and harness peers', () => {
  const w = createWorkspace({ id: 'w-at1', name: 'Attribution' });
  const o = w.arbiterOptions();
  assert.equal(o.title, 'jarvis w-at1/arbiter Jarvis');
  assert.deepEqual(o.disallowedTools, ['Agent', 'Task', 'SendMessage', 'ListAgents']);
});

test('agent sessions refuse inbound harness cross-session messages', () => {
  // session() wires the settings; the source is the contract here, as with the prompt tests.
  const src = readFileSync(new URL('../../src/agents/agents.ts', import.meta.url), 'utf8');
  assert.ok(src.includes("crossSessionInbound: 'refuse'"), 'session() must pass crossSessionInbound refuse');
  assert.ok(src.includes('...HARNESS_PEER_TOOLS'), 'every agent options set must disallow the harness peer tools');
});

test('the one-shot probes carry a registry title and refuse inbound harness messages', () => {
  const src = readFileSync(new URL('../../src/agents/agents-probe.ts', import.meta.url), 'utf8');
  const sets = src.split('query({').length - 1;
  assert.equal(src.split("crossSessionInbound: 'refuse'").length - 1, 1, 'the probe settings refuse cross-session inbound once, shared by all probes');
  assert.equal(src.split('probeTitle(').length - 1, sets, 'every probe query passes a probeTitle');
});
