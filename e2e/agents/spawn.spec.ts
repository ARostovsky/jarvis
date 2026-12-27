import { execFileSync, spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, uniq, tmp, say, events, DATA } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { testSquad, writeSquadsFile } from '../write-squads-file.ts';

test('spawn_agent starts an agent in a worktree of the project and its report reaches Jarvis', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const name = uniq('spawn');
  const id = await createWs(page, name, { project: repo });
  await open(page, name);
  // The helper runs on the fake SDK too: its task is a script.
  expect((await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"write out.txt from helper\\nsay helper done"}')).ok()).toBe(true);
  await expect(page.locator('#nodes .node', { hasText: 'helper' })).toBeVisible();

  const agent = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper').agent;
  expect(agent.cwd).toBe(join(DATA, 'worktrees', agent.id));
  expect(agent.repo).toBe(repo);
  expect(g('worktree', 'list')).toContain(`${agent.cwd} `);
  expect(g('rev-parse', '--abbrev-ref', `jarvis/${agent.id}`)).toBe(`jarvis/${agent.id}`);
  await expect.poll(() => existsSync(join(agent.cwd, 'out.txt'))).toBe(true);
  expect(readFileSync(join(agent.cwd, 'out.txt'), 'utf8')).toBe('from helper');

  // The report is delivered to Jarvis, which runs a turn on it. The routed event carries the header only;
  // the report body waits behind the unfold route (the chat line's affordance).
  const report = `[agent ${agent.id} finished, status idle, report 11 chars]`;
  await expect.poll(() => events(id).some((e) => e.type === 'routed' && e.from === agent.id && e.to === 'arbiter' && e.text === report)).toBe(true);
  await expect.poll(() => events(id).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length).toBe(2);
  await expect(page.locator('#log .report')).toContainText(`⇐ ${agent.id}: ${report}`); // in the DOM, hidden by the default VIEW
  await expect(page.locator('#nodes .node', { hasText: 'helper' })).toHaveClass(/\bidle\b/);
});

test('a report to a parent without a workdir goes to the nearest ancestor that has one', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('orphan'), { project: repo });
  const leadTask = `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'child', task: 'sleep 3000\nsay child done' })}\nsay lead done`;
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: leadTask, lead: true })}`)).ok()).toBe(true);
  const spawned = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  await expect.poll(() => spawned('child')).toBeTruthy();
  const lead = spawned('lead'), child = spawned('child');
  await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === lead.id)).toBe(true); // its report waits for the child
  rmSync(lead.cwd, { recursive: true }); // as after a restore whose branch was gone
  const report = `[agent ${child.id} finished, status idle, report 10 chars]`;
  await expect.poll(() => events(id).some((e) => e.type === 'routed' && e.from === child.id && e.to === 'arbiter' && e.text === report), { timeout: 10_000 }).toBe(true);
  expect(events(id).some((e) => e.type === 'routed' && e.from === child.id && e.to === lead.id)).toBe(false);
});

test('a parent is told when its agent passes the context or cost limit', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('alert'), { project: repo });
  const task = 'usage 250000\ncost 11\nsay big done';
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'big', task })}`)).ok()).toBe(true);
  const routed = () => events(id).filter((e) => e.type === 'routed' && e.to === 'arbiter').map((e) => e.text as string);
  // the alert bound comes from the login record's model entry, which parallel specs rewrite on this shared
  // server (a window and percents, or the plain soft percent of the reported window): whatever it holds, the
  // parent must be told once
  await expect.poll(() => routed().some((t) => /^\[agent \S+ context 250k tokens, over \d+k\]/.test(t))).toBe(true);
  await expect.poll(() => routed().some((t) => /^\[agent \S+ cost \$11\.00, over \$10\]/.test(t))).toBe(true);
  expect(routed().filter((t) => /context 250k/.test(t))).toHaveLength(1); // once per session
});

test('a spawn into the worktree of a running agent is refused with the owner named, and goes through once it stopped', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('clash'), { project: repo });
  // The uncommitted file keeps the owner's worktree through the stop's cleanup, so the same repo path still names a tree.
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'owner', task: 'write kept.txt mine\nsleep 30000\nsay owner done' })}`);
  const spawned = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  await expect.poll(() => spawned('owner')).toBeTruthy();
  const owner = spawned('owner');
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === owner.id && e.status === 'running')).toBe(true);
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'succ', task: 'say done', repo: owner.cwd })}`, 'result');
  await expect.poll(() => events(id).filter((e) => e.type === 'text' && e.agentId === 'arbiter').some((e) => (e.text as string).includes(`worktree ${owner.cwd} is owned by running agent ${owner.id} (owner); stop it first`))).toBe(true);
  expect(events(id).some((e) => e.type === 'spawned' && e.agent.name === 'succ')).toBe(false);
  await say(page, id, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: owner.id })}`);
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === owner.id && e.status === 'stopped')).toBe(true);
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'succ', task: 'say done', repo: owner.cwd })}`);
  await expect.poll(() => spawned('succ')).toBeTruthy();
  expect(spawned('succ').cwd).not.toBe(owner.cwd); // a worktree of its own, made from what the owner left
});

test('an agent has no spawn tool and no sub-agent text unless the arbiter passes lead=true', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('leadflag'), { project: repo });
  const task = 'option allowedTools\noption disallowedTools\noption systemPrompt\noption title\noption settings';
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'plain', task })}`);
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'boss', task, lead: true })}`);
  const texts = (name: string) => {
    const a = events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
    return events(id).filter((e) => e.type === 'text' && e.agentId === a?.id).map((e) => e.text as string).join('\n');
  };
  await expect.poll(() => /systemPrompt=/.test(texts('plain')) && /systemPrompt=/.test(texts('boss')) && /settings=/.test(texts('plain')) && /settings=/.test(texts('boss'))).toBe(true);
  expect(texts('plain')).not.toContain('spawn_agent');
  expect(texts('plain')).not.toContain('sub-agents'); // the delegation wording; "a background command or sub-agent finishes" in BACKGROUND_RUN_RULES is not delegation text
  expect(texts('plain')).toContain('disallowedTools=["Agent","Task","CronCreate","CronDelete","CronList","SendMessage","ListAgents"]'); // the built-in subagents, the SDK cron tools and the harness peer tools stay out for every agent
  expect(texts('plain')).toContain('"crossSessionInbound":"refuse"'); // the session settings refuse inbound harness cross-session messages
  expect(texts('plain')).toContain(`title="jarvis ${id}/`); // the registry title names the workspace and the agent
  expect(texts('plain')).toContain(' plain"');
  expect(texts('boss')).toContain('mcp__jarvis__spawn_agent');
  expect(texts('boss')).toContain('disallowedTools=["Agent","Task","CronCreate","CronDelete","CronList","SendMessage","ListAgents"]');
  expect(texts('boss')).toContain('delegate with spawn_agent');
});

test('a lead stays running and does not report while its sub-agent works; it reports after the turn that follows the child result', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('defer'), { project: repo });
  const leadTask = `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'kid', task: 'sleep 2500\nsay kid done' })}\nsay lead waiting`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'boss', task: leadTask, lead: true })}`);
  const spawned = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  await expect.poll(() => spawned('kid')).toBeTruthy();
  const boss = spawned('boss'), kid = spawned('kid');
  const leadResults = () => events(id).filter((e) => e.type === 'result' && e.agentId === boss.id).length;
  await expect.poll(leadResults).toBe(1);
  // Its turn ended, but the child still works: no report, status running.
  expect(events(id).some((e) => e.type === 'routed' && e.from === boss.id && e.to === 'arbiter')).toBe(false);
  expect(events(id).some((e) => e.type === 'status' && e.agentId === boss.id && e.status === 'idle')).toBe(false);
  const row = await listed(page, id, boss.id);
  expect(row).toContain(' running ');
  expect(row).toContain(`branch jarvis/${boss.id} `);
  expect(row).toContain('lead waiting');
  await expect.poll(() => events(id).some((e) => e.type === 'routed' && e.from === kid.id && e.to === boss.id), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => events(id).some((e) => e.type === 'routed' && e.from === boss.id && e.to === 'arbiter' && e.text.startsWith(`[agent ${boss.id} finished, status idle, no reply text, stored message unchanged]`)), { timeout: 10_000 }).toBe(true);
  expect(leadResults()).toBe(2);
  expect(events(id).filter((e) => e.type === 'routed' && e.from === boss.id && e.to === 'arbiter')).toHaveLength(1);
});

// Spawns the lead `boss` on a fresh repo; its task spawns one sub-agent per entry of kids, then ends its turn.
async function bossWith(page: any, kids: { name: string; task: string }[], extra = '') {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('held'), { project: repo });
  const leadTask = kids.map((k) => `tool mcp__jarvis__spawn_agent ${JSON.stringify(k)}`).join('\n') + `\nsay lead waiting${extra}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'boss', task: leadTask, lead: true })}`);
  const spawned = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  await expect.poll(() => kids.every((k) => spawned(k.name))).toBe(true);
  const boss = spawned('boss');
  await expect.poll(() => events(id).filter((e) => e.type === 'result' && e.agentId === boss.id).length).toBe(1);
  const toArbiter = () => events(id).filter((e) => e.type === 'routed' && e.from === boss.id && e.to === 'arbiter');
  const lastStatus = (agentId: string) => events(id).filter((e) => e.type === 'status' && e.agentId === agentId).at(-1)?.status;
  return { id, boss, kid: (n: string) => spawned(n), toArbiter, lastStatus, leadResults: () => events(id).filter((e) => e.type === 'result' && e.agentId === boss.id).length };
}

test('a held lead is released when its only sub-agent is stopped', async ({ page }) => {
  const t = await bossWith(page, [{ name: 'kid', task: 'sleep 30000' }]);
  expect(t.lastStatus(t.boss.id)).toBe('running');
  await say(page, t.id, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: t.kid('kid').id })}`);
  await expect.poll(() => t.lastStatus(t.boss.id)).toBe('idle');
  await expect.poll(() => t.toArbiter().length).toBe(1);
});

test('a held lead is released when its sub-agent fails', async ({ page }) => {
  const t = await bossWith(page, [{ name: 'kid', task: 'sleep 1500\nfail error_max_turns' }]);
  await expect.poll(() => t.toArbiter().length, { timeout: 10_000 }).toBe(1);
  expect(t.lastStatus(t.boss.id)).toBe('idle');
  expect(t.leadResults()).toBe(2);
});

test('a released lead with live background work reports nothing; its wake turn delivers the finish message', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf-8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('bglead'), { project: repo });
  // The lead starts a tracked background task, spawns its only sub-agent and parks held; bgwake completes the
  // task (and runs its wake turn, say VERDICT: verified) 5 s later, well after the release below.
  const leadTask = `bg npm test\nbgwake 5000 say VERDICT: verified\ntool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'kid', task: 'sleep 30000' })}\nsay lead waiting`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'boss', task: leadTask, lead: true })}`);
  const spawned = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  await expect.poll(() => spawned('kid')).toBeTruthy();
  const boss = spawned('boss'), kid = spawned('kid');
  const toArbiter = () => events(id).filter((e) => e.type === 'routed' && e.from === boss.id && e.to === 'arbiter');
  await expect.poll(() => events(id).filter((e) => e.type === 'result' && e.agentId === boss.id).length).toBe(1); // held: deferred, as before
  expect(toArbiter()).toHaveLength(0);
  // The only sub-agent is stopped: the lead is released, but its own background task is live, so the release
  // sends no finish message and parks the lead as parked (the parked status and the would-be report are
  // emitted together).
  await say(page, id, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: kid.id })}`);
  await expect.poll(() => events(id).filter((e) => e.type === 'status' && e.agentId === boss.id).at(-1)?.status).toBe('parked');
  expect(toArbiter()).toHaveLength(0);
  // The task completes, the wake turn ends with nothing pending: the one finish message is the real one.
  await expect.poll(() => toArbiter().length, { timeout: 15_000 }).toBe(1);
  expect(toArbiter()[0].text).toContain('VERDICT: verified');
  expect(toArbiter().some((e) => (e.text as string).includes('lead waiting'))).toBe(false); // the release reported nothing
});

test('two sub-agents finishing close together wake the lead once and it reports once', async ({ page }) => {
  const t = await bossWith(page, [{ name: 'k1', task: 'sleep 1500\nsay one done' }, { name: 'k2', task: 'sleep 1700\nsay two done' }]);
  await expect.poll(() => t.toArbiter().length, { timeout: 10_000 }).toBe(1);
  await expect.poll(t.leadResults).toBe(2);
  expect(events(t.id).filter((e) => e.type === 'status' && e.agentId === t.boss.id && e.status === 'idle')).toHaveLength(1);
  await expect.poll(() => events(t.id).filter((e) => e.type === 'routed' && e.to === 'arbiter' && e.from === t.boss.id).length).toBe(1);
  expect(events(t.id).filter((e) => e.type === 'result' && e.agentId === t.boss.id)).toHaveLength(2);
});

test('a held lead that is stopped stays stopped, and resumes with a report of its own', async ({ page }) => {
  const t = await bossWith(page, [{ name: 'kid', task: 'sleep 30000' }]);
  await say(page, t.id, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: t.boss.id })}`);
  await expect.poll(() => t.lastStatus(t.boss.id), { timeout: 10_000 }).toBe('stopped');
  await say(page, t.id, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: t.kid('kid').id })}`);
  // the kid's stop must have run before the boss's state is final: say only queues, so poll for it
  await expect.poll(() => t.lastStatus(t.kid('kid').id), { timeout: 10_000 }).toBe('stopped');
  expect(t.lastStatus(t.boss.id)).toBe('stopped'); // no false "finished idle"
  expect(t.toArbiter()).toHaveLength(0);
  await say(page, t.id, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: t.boss.id, message: 'say resumed' })}`);
  // the finish event carries the header only, so the resume proves itself through the turn's own text and the finish flag
  await expect.poll(() => t.toArbiter().some((e) => e.finish === true), { timeout: 30_000 }).toBe(true); // the resume restarts a stopped session: on a loaded host that turn can outlast 10 s
  await expect.poll(() => events(t.id).some((e) => e.type === 'text' && e.agentId === t.boss.id && e.text === 'resumed')).toBe(true);
  await expect.poll(() => t.lastStatus(t.boss.id)).toBe('idle'); // the idle event trails the report
});

test('the arbiter is never held: it is idle while its agent works', async ({ page }) => {
  const t = await bossWith(page, [{ name: 'kid', task: 'sleep 30000' }]);
  expect(t.lastStatus('arbiter')).toBe('idle');
});

// What list_agents (the tool the arbiter sees) reports per agent: one line, `<id> <status> [branch <b>] <head of lastText>`.
async function listed(page: any, ws: string, id: string, include?: 'all') {
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  const before = texts().length;
  await say(page, ws, `tool mcp__jarvis__list_agents ${JSON.stringify(include ? { include } : {})}`, 'result');
  await expect.poll(() => texts().length).toBeGreaterThan(before);
  return texts().at(-1)!.split('\n').find((l) => l.startsWith(`${id} `));
}

test('a message to a held lead carries the queued child result, and no result is lost', async ({ page }) => {
  const t = await bossWith(page, [{ name: 'k1', task: 'sleep 1000\nsay one done' }, { name: 'k2', task: 'sleep 30000' }]);
  await expect.poll(() => events(t.id).some((e) => e.type === 'routed' && e.from === t.kid('k1').id && e.to === t.boss.id), { timeout: 10_000 }).toBe(true);
  expect(t.lastStatus(t.boss.id)).toBe('running'); // k2 still works: k1's result is queued, not delivered
  expect(t.leadResults()).toBe(1);
  await say(page, t.id, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: t.boss.id, message: 'echo' })}`);
  await expect.poll(() => events(t.id).some((e) => e.type === 'text' && e.agentId === t.boss.id && e.text.includes(`[agent ${t.kid('k1').id} finished, status idle, report 8 chars]`))).toBe(true);
  await expect.poll(t.leadResults).toBe(2);
  // k2 ends during no turn of the lead: it is released and nothing queued is left to leak into a later wake.
  await say(page, t.id, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: t.kid('k2').id })}`);
  await expect.poll(() => t.toArbiter().length).toBe(1);
  expect(t.lastStatus(t.boss.id)).toBe('idle');
  expect(t.leadResults()).toBe(2);
});

// The delivery layer of the roster tools: one compact line per agent, the full text in one read_agent call.
test('list_agents is a compact roster and read_agent returns the full last message in one call', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const id = await createWs(page, uniq('roster'), { project: repo });
  const said = 'z'.repeat(5000);
  expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'helper', task: `say ${said}` })}`)).ok()).toBe(true);
  const helper = () => events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent;
  await expect.poll(helper).toBeTruthy();
  await expect.poll(() => events(id).some((e) => e.type === 'routed' && e.from === helper().id && e.to === 'arbiter')).toBe(true); // its turn is over
  const texts = () => events(id).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  const last = async (script: string) => {
    const before = texts().length;
    expect((await say(page, id, script, 'result')).ok()).toBe(true);
    await expect.poll(() => texts().length).toBeGreaterThan(before);
    return texts().at(-1)!;
  };
  expect(await last(`tool mcp__jarvis__read_agent ${JSON.stringify({ id: helper().id })}`)).toBe(said); // the whole message, no paging, no cut notice
  expect(await last(`tool mcp__jarvis__read_agent ${JSON.stringify({ id: 'nope' })}`)).toBe('no such agent');
  expect(await listed(page, id, helper().id)).toBe(`${helper().id} idle branch jarvis/${helper().id} ${'z'.repeat(100)}`);
  await say(page, id, `tool mcp__jarvis__stop_agent ${JSON.stringify({ id: helper().id })}`);
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === helper().id && e.status === 'stopped')).toBe(true);
  expect(await listed(page, id, helper().id)).toBeUndefined(); // stopped agents are hidden
  expect(await listed(page, id, helper().id, 'all')).toContain(`${helper().id} stopped `); // include "all" shows them
});

test('a spawn result carries the brief byte count, and a brief over the ~1 KB norm warns', async ({ page }) => {
  const id = await createWs(page, uniq('brief'));
  const texts = () => events(id).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  const spawn = async (name: string, task: string) => {
    const before = texts().length;
    expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`, 'result')).ok()).toBe(true);
    await expect.poll(() => texts().length).toBeGreaterThan(before);
    return texts().at(-1)!;
  };
  const big = `say big done\n${'x'.repeat(1200)}`;
  const warned = await spawn('big', big);
  expect(warned).toContain(`WARNING: the brief is ${Buffer.byteLength(big)} bytes, over the ~1 KB norm: carry pointers (paths, shas, acceptance criteria), not code quotes, diffs or fact sheets.`);
  expect(warned).toContain(`"briefBytes": ${Buffer.byteLength(big)}`);
  const small = await spawn('small', 'say small done');
  expect(small).not.toContain('WARNING'); // under the norm: no warning block
  expect(small).toContain(`"briefBytes": ${Buffer.byteLength('say small done')}`);
});

// Role-based spawn (plan 3.4/6): the shared server has no squads file, so these tests run on a server of their
// own whose data dir carries one (searcher/haiku/low, coder/sonnet/medium, reviewer/opus/high, squad "default").
// Own config home too, holding the login triple: the [sees images] markers of the role list read the login
// catalog, which must not depend on what other specs write into the shared worker config.
test.describe('role-based spawn', () => {
  const URL = `http://127.0.0.1:${MAIN_PORT + 1006}`;
  const data = tmp('squads');
  const cfg = tmp('squadsCfg');
  writeSquadsFile(data);
  mkdirSync(join(cfg, 'jarvis'), { recursive: true });
  writeFileSync(join(cfg, 'jarvis', 'connections.json'), JSON.stringify({ version: 1, connections: [], login: { models: ['haiku', 'sonnet', 'opus'].map((id) => ({ id, capabilities: { vision: true, websearch: true } })) } }));
  let server: ChildProcess | undefined;
  test.use({ baseURL: URL });

  test.beforeAll(async () => {
    server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 1006), XDG_DATA_HOME: data, XDG_CONFIG_HOME: cfg, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  });
  test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });
  test.afterEach(() => writeSquadsFile(data)); // a test that rewrote the squad file restores the canonical one

  const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
  const say2 = (page: any, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
  const events2 = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
  const spawned = (ws: string, name: string) => events2(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const texts = (ws: string, agentId: string) => events2(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');

  test('a spawn through a role runs on the role model and effort', async ({ page }) => {
    const r = await post(page, '/api/workspaces', { name: uniq('role') });
    const ws = (await r.json()).id;
    await say2(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'code', task: 'option model\noption effort', role: 'coder' })}`);
    await expect.poll(() => spawned(ws, 'code')).toBeTruthy();
    expect(spawned(ws, 'code')).toMatchObject({ role: 'coder', model: 'sonnet', effort: 'medium' });
    await expect.poll(() => texts(ws, spawned(ws, 'code').id)).toContain('model="sonnet"');
    expect(texts(ws, spawned(ws, 'code').id)).toContain('effort="medium"');
  });

  test('an unknown role is refused; a role the file dropped is refused by the refreshed enum of the live session', async ({ page }) => {
    const r = await post(page, '/api/workspaces', { name: uniq('norole') });
    const ws = (await r.json()).id;
    await say2(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'bad', task: 'say no', role: 'nope' })}`, 'result');
    await expect.poll(() => texts(ws, 'arbiter')).toContain('expected one of'); // the role enum of the squad
    expect(texts(ws, 'arbiter')).toContain('reviewer');
    expect(spawned(ws, 'bad')).toBeUndefined();
    // The [squad] note of the first message after the edit pushes the fresh tool schema into the live session,
    // so the role the file dropped is refused by the enum itself, and the enum lists the fresh squad's roles
    // (the handler's 'unknown role' refusal stays for a mid-turn edit, unit-tested in test/agents/roles.test.ts).
    await say2(page, ws, 'say session up');
    writeSquadsFile(data, { squads: [testSquad({ roles: [
      { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
      { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder' },
    ] })] });
    await say2(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'gone', task: 'say no', role: 'reviewer' })}`, 'result');
    const lastText = () => events2(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string).at(-1) ?? '';
    await expect.poll(() => lastText()).toContain('Invalid option: expected one of'); // the refreshed enum refuses the dropped role
    expect(lastText()).toContain('searcher');
    expect(lastText()).toContain('coder');
    expect(lastText()).not.toContain('reviewer'); // the stale enum would still list it and let the call through
    expect(spawned(ws, 'gone')).toBeUndefined();
  });

  test('a lead spawns a role above its base rank: the child runs under that role, with no NOTE', async ({ page }) => {
    const r = await post(page, '/api/workspaces', { name: uniq('rankfree') });
    const ws = (await r.json()).id;
    await say2(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'boss', role: 'coder', lead: true, task: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'judge', task: 'say judged', role: 'reviewer' })}\nresult\nsay lead done` })}`);
    await expect.poll(() => spawned(ws, 'judge')).toBeTruthy();
    expect(spawned(ws, 'judge')).toMatchObject({ role: 'reviewer', model: 'opus', effort: 'high' }); // the requested role, not the lead's own coder
    await expect.poll(() => texts(ws, spawned(ws, 'boss').id)).toContain('lead done');
    expect(texts(ws, spawned(ws, 'boss').id)).not.toContain('NOTE'); // a clean role spawn carries no adjustment
  });

  test('a lead at a lower effort spawns a role at the role\'s own effort: no clamp, an explicit effort is honored', async ({ page }) => {
    const r = await post(page, '/api/workspaces', { name: uniq('effclamp') });
    const ws = (await r.json()).id;
    await say2(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'boss', lead: true, effort: 'low', task: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'rev', task: 'say reviewed', role: 'reviewer' })}\nresult\ntool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lo', task: 'say low', role: 'searcher', effort: 'high' })}\nresult\nsay lead done` })}`);
    await expect.poll(() => spawned(ws, 'rev')).toBeTruthy();
    expect(spawned(ws, 'rev')).toMatchObject({ role: 'reviewer', model: 'opus', effort: 'high' }); // the reviewer's own high, though the lead runs at low
    await expect.poll(() => spawned(ws, 'lo')).toBeTruthy();
    expect(spawned(ws, 'lo')).toMatchObject({ role: 'searcher', effort: 'high' }); // an explicitly passed effort is honored as-is
    expect(texts(ws, spawned(ws, 'boss').id)).not.toContain('effort lowered');
  });

  test('a pipeline step resolves its role through the squad; an unknown role pauses the pipeline', async ({ page }) => {
    const r = await post(page, '/api/workspaces', { name: uniq('piperole') });
    const ws = (await r.json()).id;
    const spec = (name: string, role: string) => { const f = join(tmp('pipesquad'), `${name}.yaml`); writeFileSync(f, `pipeline: ${name}\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\nstart: a\nsteps:\n  a:\n    agent: {name: wa, role: ${role}}\n    workdir: none\n    prompt: |\n      say step done\n    on: {verified: done, failed: escalate}\n`); return f; };
    await say2(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: spec('rolestep', 'coder') })}`);
    await expect.poll(() => spawned(ws, 'wa')).toBeTruthy();
    expect(spawned(ws, 'wa')).toMatchObject({ role: 'coder', model: 'sonnet', effort: 'medium' });
    // A step role the squad does not define: the spawn fails, the pipeline pauses and the arbiter is told.
    const was = events2(ws).filter((e) => e.type === 'spawned' && e.agent.name === 'wa').length;
    await say2(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: spec('rolemissing', 'nope') })}`);
    await expect.poll(() => events2(ws).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text.includes('Paused after a failed start: could not start item i1: unknown role "nope"')), { timeout: 10_000 }).toBe(true);
    expect(events2(ws).some((e) => e.type === 'pipeline_stopped' && e.reason === 'paused')).toBe(true);
    expect(events2(ws).filter((e) => e.type === 'spawned' && e.agent.name === 'wa').length).toBe(was); // the refused step spawned no agent
  });

  // The disabled-role refusals spawn_agent takes (the squad flag, the Squad tab's override) hold for a pipeline
  // step spawn too: the failed spawn pauses the pipeline through the failed-start path, and a Squad-tab On
  // override resumes it, so the pause needs no squad edit.
  test('a pipeline step role disabled in the squad or set Off in the Squad tab pauses the pipeline; a Squad-tab On resumes it', async ({ page }) => {
    const r = await post(page, '/api/workspaces', { name: uniq('pipedis') });
    const ws = (await r.json()).id;
    const dis = testSquad({ roles: [
      { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
      { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder', disabled: true },
      { id: 'reviewer', description: 'reviews code', model: 'opus', effort: 'high', base: 'reviewer' },
    ] });
    const spec = (name: string, agent: string) => { const f = join(tmp('pipesquad'), `${name}.yaml`); writeFileSync(f, `pipeline: ${name}\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\nstart: a\nsteps:\n  a:\n    agent: {name: ${agent}, role: coder}\n    workdir: none\n    prompt: |\n      say step done\n    on: {verified: done, failed: escalate}\n`); return f; };
    const paused = (pid: string) => events2(ws).some((e) => e.type === 'pipeline_stopped' && e.reason === 'paused' && e.pid === pid && String(e.note ?? '').includes('Paused after a failed start: could not start item i1: role "coder" is disabled for this workspace'));
    const members = (map: object) => page.request.patch('/api/workspaces/members', { headers: { origin: URL }, data: { ws, members: map } });
    // the squad disables the coder role: the step spawn refuses it as spawn_agent does, and the pipeline pauses
    writeSquadsFile(data, { squads: [dis] });
    await say2(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: spec('squaddis', 'wa') })}`);
    await expect.poll(() => paused('squaddis'), { timeout: 10_000 }).toBe(true);
    expect(spawned(ws, 'wa')).toBeUndefined(); // the refused step spawned no agent
    // the Squad tab's On wins over the squad flag: the resume takes the item and the step agent starts
    expect((await members({ coder: 'on' })).status()).toBe(204);
    expect((await post(page, '/api/pipelines/squaddis/resume', { ws })).status()).toBe(200);
    await expect.poll(() => spawned(ws, 'wa')).toBeTruthy();
    expect(spawned(ws, 'wa')).toMatchObject({ role: 'coder', model: 'sonnet' });
    // the Squad tab's Off alone (the squad flag back to enabled, the override cleared) pauses the same way
    writeSquadsFile(data);
    expect((await members({})).status()).toBe(204);
    expect((await members({ coder: 'off' })).status()).toBe(204);
    await say2(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: spec('memberoff', 'wb') })}`);
    await expect.poll(() => paused('memberoff'), { timeout: 10_000 }).toBe(true);
    expect(spawned(ws, 'wb')).toBeUndefined(); // the Off word alone refused the role the squad still enables
    const refusals = events2(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter' && typeof e.text === 'string' && e.text.includes('could not start item i1: role "coder" is disabled for this workspace'));
    expect(refusals).toHaveLength(2); // the arbiter was told of both pauses
  });

  test('a pipeline step role without its own effort runs at medium', async ({ page }) => {
    const r = await post(page, '/api/workspaces', { name: uniq('pipenoef') });
    const ws = (await r.json()).id;
    writeSquadsFile(data, { squads: [testSquad({ roles: [
      { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
      { id: 'coder', description: 'writes code', model: 'sonnet', base: 'coder' },
      { id: 'reviewer', description: 'reviews code', model: 'opus', effort: 'high', base: 'reviewer' },
    ] })] }); // the coder role carries no effort of its own
    const f = join(tmp('pipesquad'), 'noeffort.yaml');
    writeFileSync(f, `pipeline: noeffort\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\nstart: a\nsteps:\n  a:\n    agent: {name: wa, role: coder}\n    workdir: none\n    prompt: |\n      say step done\n    on: {verified: done, failed: escalate}\n`);
    await say2(page, ws, `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec: f })}`);
    await expect.poll(() => spawned(ws, 'wa')).toBeTruthy();
    expect(spawned(ws, 'wa')).toMatchObject({ role: 'coder', effort: 'medium' });
  });
});
