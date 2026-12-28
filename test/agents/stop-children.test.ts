// A stop ends the stopped agent's own children, not just its CLI process: the SDK's abort ends the CLI alone,
// and the CLI's background children (each its own process group) would survive it as orphans. The fake SDK
// runs its "CLI" through the server's spawn wrap (JARVIS_FAKE_SDK_CHILD_CMD), so the pid capture of session(),
// the /proc sweep of kill and the signal escalation all run for real: stop an idle worker whose fake CLI holds
// two real sleeps, and exactly that worker's sleeps are gone, while the arbiter's own pair lives on.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-stop-children-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-stop-children-cfg-'));
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
process.env.JARVIS_FAKE_SDK_CHILD_CMD = 'sleep 4711 & sleep 4712 & wait'; // the marker sleeps of a fake CLI: 4711 and 4712 appear in no other test
const data = process.env.XDG_DATA_HOME;

const { addWorkspace, ARBITER, stopSessions } = await import('../../src/agents/agents.ts');

const sleepPids = (): number[] => {
  const out: number[] = [];
  for (const name of readdirSync('/proc')) {
    if (name[0] < '0' || name[0] > '9') continue;
    try { if (/^sleep 471[12]/.test(readFileSync(`/proc/${name}/cmdline`, 'utf8').replace(/\0/g, ' ').trim())) out.push(Number(name)); } catch {}
  }
  return out;
};
after(() => { for (const pid of sleepPids()) { try { process.kill(pid, 'SIGKILL'); } catch {} } });

const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

test('stop ends the agent CLI children that outlive its turns', async () => {
  const w = addWorkspace('stop-children', undefined);
  const log = join(data, 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task: 'say done' })}\nresult`, 'system');
  const id = () => events().find((e) => e.type === 'spawned' && e.agent.name === 'worker')?.agent.id as string | undefined;
  await until(() => !!id() && events().some((e) => e.type === 'result' && e.agentId === id())); // the worker idled: its session, like every session, holds its fake CLI alive
  await until(() => sleepPids().length >= 4); // two sessions (arbiter and worker), each fake CLI holding its two sleeps
  w.stopAgent(id()!);
  await until(() => sleepPids().length === 2); // the stop ended the worker's pair; the arbiter's own live on
});

// The shutdown sweep of a stop signal (SIGTERM/SIGINT in server.ts) ends the sessions of every workspace with a
// bare kill (no status flip: a restart after the stop must replay every agent the way it was), so no agent CLI
// outlives the server: after it, no marker sleep is left.
test('the shutdown sweep ends the sessions of every workspace', async () => {
  await stopSessions();
  await until(() => sleepPids().length === 0); // the arbiter's pair died with its session, nothing orphaned
});
