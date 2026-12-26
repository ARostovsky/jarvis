// The finish routing at a turn end: live background work suppresses a finish only when the turn produced no
// reply text (the work is parked, the wake turn is the real finish), a turn with a reply reports regardless,
// and a no-reply finish without background work says so instead of naming a report size.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-finish-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-finish-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
const data = process.env.XDG_DATA_HOME;

const { addWorkspace, ARBITER } = await import('../../src/agents/agents.ts');

const until = async (f: () => boolean) => { for (let i = 0; i < 300 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

// Spawns `worker` with the task script and returns the helpers over its workspace log.
async function spawnWorker(name: string, task: string) {
  const w = addWorkspace(name, undefined);
  const log = join(data, 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task })}\nresult`, 'system');
  const id = () => events().find((e) => e.type === 'spawned' && e.agent.name === 'worker')?.agent.id as string | undefined;
  await until(() => !!id());
  const results = () => events().filter((e) => e.type === 'result' && e.agentId === id());
  const reports = () => events().filter((e) => e.type === 'routed' && e.from === id() && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text));
  return { w, events, id, results, reports };
}

test('a turn with a real reply and live background work routes its finish', async () => {
  // The browser-logist case: the turn starts a task that stays live and still produces a report.
  const t = await spawnWorker('bg-reply', 'bg sleep 60\nsay VERDICT: verified\nsay done');
  await until(() => t.reports().length > 0);
  assert.equal(t.reports()[0].text, `[agent ${t.id()} finished, VERDICT: verified, report 22 chars]`);
  const status = t.events().filter((e) => e.type === 'status' && e.agentId === t.id()).at(-1)?.status;
  assert.equal(status, 'idle'); // the turn is over; the live task alone holds nothing back
});

test('a turn with no reply text and live background work sends no finish; the wake turn delivers the real one', async () => {
  // bgwake's script separates its lines with a literal backslash-n, as with later.
  const t = await spawnWorker('bg-silent', 'bg sleep 60\nbgwake 400 say VERDICT: verified\\nsay done');
  await until(() => t.results().length >= 1); // the parked turn ended
  await new Promise((r) => setTimeout(r, 800)); // past the 400 ms wake arm, before the wake turn's report
  assert.equal(t.reports().length, 0, 'the parked turn reported nothing');
  await until(() => t.reports().length === 1); // the wake turn runs after the 1.5 s later-turn delay
  assert.equal(t.reports()[0].text, `[agent ${t.id()} finished, VERDICT: verified, report 22 chars]`);
  assert.equal(t.results().length, 2);
});

test('a turn with no reply text and no background work routes the finish with the explicit no-reply wording', async () => {
  // First a real report, so a stored message exists; the next turn answers a tool call only and says nothing.
  const t = await spawnWorker('no-reply', 'say first report');
  await until(() => t.reports().length === 1);
  assert.equal(t.reports()[0].text, `[agent ${t.id()} finished, status idle, report 12 chars]`); // the routed event carries the header only; the body waits behind the unfold route
  assert.equal(t.reports()[0].finish, true);
  t.w.sendToAgent(t.id()!, 'bash true');
  await until(() => t.reports().length === 2);
  assert.equal(t.reports()[1].text, `[agent ${t.id()} finished, status idle, no reply text, stored message unchanged]`);
});

// The fake sessions keep the process alive: end it once the reports are out (a failure keeps its exit code).
after(() => void setTimeout(() => process.exit(process.exitCode), 300));
