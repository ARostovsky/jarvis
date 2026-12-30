// The gate wiring in agents.ts: a verified report waits for the repo's gate command and carries its outcome to the arbiter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-gate-test-')));
const repos = Object.fromEntries(['pass', 'fail', 'slow', 'off', 'stopg', 'delg', 'rest', 'canc', 'hold', 'nf', 'nfmiss', 'nfempty', 'nfother', 'nfenv', 'nfedit', 'queue', 'broken', 'detach'].map((k) => {
  const r = join(tmp, k);
  mkdirSync(r);
  for (const a of [['init', '-q', '-b', 'main'], ['commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  return [k, r];
}));
process.env.XDG_DATA_HOME = join(tmp, 'data');
process.env.JARVIS_FAKE_SDK = resolve('e2e/fake-sdk.ts');
process.env.JARVIS_VERIFY_GATE_TIMEOUT_S = '3';
process.env.JARVIS_VERIFY_GATE = JSON.stringify({ [repos.pass]: 'echo all green', [repos.broken]: 'echo broken ok', [repos.detach]: 'echo detach ok', [repos.fail]: 'echo one; echo boom >&2; exit 2', [repos.slow]: 'echo started; sleep 30', ...Object.fromEntries(['stopg', 'delg', 'rest', 'canc'].map((k) => [repos[k], `echo $$ > ${tmp}/${k}.pid; sleep 60`])), [repos.hold]: 'sleep 1.5; echo held ok', [repos.nfenv]: 'echo from env', [repos.queue]: `echo x >> ${tmp}/queue.cnt` }); // 'off' has no gate
const { addWorkspace, loadWorkspaces, workspaces, ARBITER } = await import('../../src/agents/agents.ts');

const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };

async function finished(kind: string, verdict = 'verified', edit = 'write change.txt x\n'): Promise<string> {
  const w = addWorkspace(kind, repos[kind]);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task: `${edit}say VERDICT: ${verdict}\nsay done` })}\nresult`, 'system');
  await until(() => events().some((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text)));
  return events().find((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text)).text;
}

test('a passing gate leaves the green one-line report plus its gate note', async () => {
  const t = await finished('pass');
  assert.match(t, /^\[agent \S+ finished, VERDICT: verified, report 22 chars\]\n\[server gate passed: echo all green \(\d+(\.\d)?s\)\]$/); // no body: the verdict rides in the header
});

test('a failing gate downgrades the verdict to partial and shows the output tail', async () => {
  const t = await finished('fail');
  assert.match(t, /^\[agent \S+ finished, VERDICT: verified, report 22 chars\]\n\[server gate FAILED/); // a gate downgrade is not green: the note rides the event, no preview of the body
  assert.match(t, /gate FAILED: exit 2/);
  assert.match(t, /downgraded from verified to partial because the gate failed/);
  assert.match(t, /one\nboom$/);
});

test('a gate that times out is killed and reported', async () => {
  const t0 = Date.now();
  const t = await finished('slow');
  assert.match(t, /gate FAILED: timed out/);
  assert.match(t, /started$/);
  assert.ok(Date.now() - t0 < 20_000);
});

test('no gate for the repo, or a verdict other than verified: no gate line', async () => {
  assert.doesNotMatch(await finished('off'), /gate/);
  assert.doesNotMatch(await finished('fail', 'partial'), /gate/);
});

test('an agent that changed nothing skips the gate and says so', async () => {
  const t = await finished('pass', 'verified', '');
  assert.match(t, /^\[agent \S+ finished, VERDICT: verified, report 22 chars\]\n\[server gate skipped: no changes in worktree\]$/);
  assert.doesNotMatch(t, /gate passed/);
});

// The gate markers are notices: a finish line's unfold (reportText, the read_agent route) walks back to the
// sender's latest non-notice text, so it must land on the report, never on the marker; the marker still renders
// in the agent's log. Both shapes: the skipped gate and the running one.
test('the gate markers are notices, so the finish line unfolds the real report while the marker still renders', async () => {
  for (const [name, edit, marker] of [['unfskip', '', 'gate skipped: no changes'], ['unfrun', 'write change.txt x\n', 'gate running: echo all green']] as const) {
    const w = addWorkspace(name, repos.pass);
    const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
    const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task: `${edit}say VERDICT: verified\nsay done` })}\nresult`, 'system');
    await until(() => reports(events).length > 0);
    const id = events().find((e) => e.type === 'spawned' && e.agent.name === 'worker').agent.id as string;
    const mark = events().find((e) => e.type === 'text' && e.agentId === id && (e.text as string).startsWith(marker));
    assert.ok(mark, `no ${marker} marker in the log`);
    assert.equal(mark.notice, true, 'the marker is a server notice, not what the agent said');
    assert.ok(JSON.parse(await w.agentLog(id)).events.some((e: any) => String(e.text) === marker), 'the agent log still renders the marker');
    const pos = events().findIndex((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text)) + 1; // a line's log position is its 1-based index
    assert.equal(await w.reportText(id, pos), 'done'); // the real report, not the marker
    assert.equal(await w.reportText(id, 0), 'done'); // unbounded too: reportText skips notices on every walk
  }
});

test('a broken repo during the check does not lose the report: the gate runs', async () => {
  const w = addWorkspace('broken', repos.broken);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const task = `bash rm -rf ${join(repos.broken, '.git')}\nsay VERDICT: verified\nsay done`;
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task })}\nresult`, 'system');
  await until(() => events().some((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text)));
  assert.ok(events().some((e) => e.type === 'result' && e.verdict === 'verified'));
  assert.match(events().find((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text)).text, /gate (passed|FAILED)/);
});

test('a commit hidden by a detach back to the start commit still runs the gate', async () => {
  const task = 'bash git -c user.name=t -c user.email=t@t commit -q --allow-empty -m w && git checkout -q --detach HEAD~1\nsay VERDICT: verified\nsay done';
  const w = addWorkspace('detach', repos.detach);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task })}\nresult`, 'system');
  await until(() => events().some((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text)));
  assert.match(events().find((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text)).text, /gate passed: echo detach ok/);
});

// A verified agent stays running while its gate runs.
async function gating(kind: string, name = 'worker') {
  const w = addWorkspace(kind, repos[kind]);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: 'write change.txt x\nsay VERDICT: verified\nsay done' })}\nresult`, 'system');
  const pidFile = join(tmp, `${kind}.pid`);
  await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '');
  const id = events().find((e) => e.type === 'spawned' && e.agent.name === name).agent.id as string;
  return { w, log, events, id, pid: Number(readFileSync(pidFile, 'utf8')) };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const reports = (events: () => any[]) => events().filter((e) => e.type === 'routed' && e.to === ARBITER && /^\[agent \S+ finished/.test(e.text));

test('stop during the gate kills it and sends no report', async () => {
  const g = await gating('stopg');
  assert.equal(g.w.summary().running > 0, true); // the gated agent counts as working
  g.w.stopAgent(g.id);
  await until(() => !alive(g.pid));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(reports(g.events).length, 0);
  assert.equal(g.events().filter((e) => e.type === 'status' && e.agentId === g.id).at(-1).status, 'stopped');
});

test('delete during the gate kills it and sends no report', async () => {
  const g = await gating('delg');
  await g.w.deleteAgent(g.id, 'discard');
  await until(() => !alive(g.pid));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(reports(g.events).length, 0);
});

test('a restart during the gate leaves the agent running in the log, so restore treats it as a lost turn', async () => {
  const g = await gating('rest');
  assert.equal(g.events().filter((e) => e.type === 'status' && e.agentId === g.id).at(-1).status, 'running'); // never idle before the gate ends
  const snapshot = readFileSync(g.log, 'utf8');
  process.kill(-g.pid, 'SIGKILL'); // the old server's gate dies with it
  await until(() => g.events().length > snapshot.split('\n').filter(Boolean).length);
  await new Promise((r) => setTimeout(r, 1000)); // the old server's own report turn ends
  writeFileSync(g.log, snapshot); // the log as the dead server left it
  workspaces.clear();
  loadWorkspaces();
  const again = workspaces.get(g.w.meta.id)!;
  assert.equal(again.summary().running, 0); // restore ends the lost turn (the agent's last logged status was running, which is what a gated restart relies on)
});

test('the log shows the gate start and its cancellation by a new message', async () => {
  const g = await gating('canc');
  const texts = () => g.events().filter((e) => e.type === 'text' && e.agentId === g.id).map((e) => e.text);
  assert.ok(texts().some((t) => t.startsWith('gate running: echo $$')));
  g.w.sendToAgent(g.id, 'say again');
  await until(() => !alive(g.pid));
  assert.ok(texts().includes('gate cancelled: new turn'));
  assert.ok(g.events().filter((e) => e.type === 'text' && e.agentId === g.id && String(e.text).startsWith('gate ')).every((e) => e.notice === true), 'both markers are notices');
});

test('a held lead waits for a child still in its gate and gets one combined turn', async () => {
  const w = addWorkspace('hold', repos.hold);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const spawn = (name: string, task: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`;
  const task = [spawn('a', 'write change.txt x\nsay VERDICT: verified\nsay a'), spawn('b', 'sleep 600\nsay VERDICT: partial\nsay b'), 'say lead waits'].join('\n');
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task, lead: true })}\nresult`, 'system');
  const lead = () => events().find((e) => e.type === 'spawned' && e.agent.name === 'lead')?.agent.id;
  const results = () => events().filter((e) => e.type === 'result' && e.agentId === lead()).length;
  await until(() => results() >= 2);
  await new Promise((r) => setTimeout(r, 2500)); // an early wake by the child that finished first would add a third turn
  assert.equal(results(), 2); // the turn that spawned, one for both results
});

// The gate file `gate` in the root of the workspace's notes folder.
const notesGate = (kind: string, content?: string) => {
  const notes = join(tmp, `notes-${kind}`);
  mkdirSync(notes, { recursive: true });
  if (content !== undefined) writeFileSync(join(notes, 'gate'), content);
  return notes;
};
async function reportOf(project: string, notes: string, repo?: string): Promise<string> {
  const w = addWorkspace(`n${Math.random()}`, project, undefined, notes);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task: 'write change.txt x\nsay VERDICT: verified\nsay done', ...(repo && { repo }) })}\nresult`, 'system');
  await until(() => reports(events).length > 0);
  return reports(events)[0].text;
}

test('the gate file in the notes folder runs, multi-line, with the duration', async () => {
  const t = await reportOf(repos.nf, notesGate('nf', '  echo line one\necho line two\n'));
  assert.match(t, /\[server gate passed: echo line one\necho line two \(\d+(\.\d)?s\)\]$/);
});

test('a missing or empty gate file means no gate', async () => {
  assert.doesNotMatch(await reportOf(repos.nfmiss, notesGate('nfmiss')), /gate/);
  assert.doesNotMatch(await reportOf(repos.nfempty, notesGate('nfempty', ' \n')), /gate/);
});

test('an agent in another repo than the workspace project gets no file gate', async () => {
  assert.doesNotMatch(await reportOf(repos.nfother, notesGate('nfother', 'echo nope'), repos.off), /gate/);
});

test('the env override wins over the gate file', async () => {
  const t = await reportOf(repos.nfenv, notesGate('nfenv', 'echo from file'));
  assert.match(t, /gate passed: echo from env /);
  assert.doesNotMatch(t, /from file/);
});

test('the gate file is read at gate time: an edit changes the next run', async () => {
  const notes = notesGate('nfedit', 'echo first');
  assert.match(await reportOf(repos.nfedit, notes), /gate passed: echo first /);
  writeFileSync(join(notes, 'gate'), 'echo second');
  assert.match(await reportOf(repos.nfedit, notes), /gate passed: echo second /);
});

test('a verified report with another turn already queued starts no gate; the last turn runs it once', async () => {
  const w = addWorkspace('queue', repos.queue);
  const log = join(tmp, 'data', 'jarvis', 'workspaces', w.meta.id, 'events.jsonl');
  const events = (): any[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  w.sendToAgent(ARBITER, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'worker', task: 'write change.txt x\nsay VERDICT: verified\nsleep 800\nsay done' })}\nresult`, 'system');
  await until(() => events().some((e) => e.type === 'spawned' && e.agent.name === 'worker'));
  const id = events().find((e) => e.type === 'spawned' && e.agent.name === 'worker').agent.id as string;
  w.sendToAgent(id, 'say VERDICT: verified\nsay again'); // arrives while the first turn runs: queued behind it
  await until(() => reports(events).length >= 2);
  const [first, second] = reports(events).map((e) => e.text as string);
  assert.doesNotMatch(first, /gate/);
  assert.match(second, /gate passed: echo x/);
  assert.equal(readFileSync(join(tmp, 'queue.cnt'), 'utf8').trim().split('\n').length, 1);
});
