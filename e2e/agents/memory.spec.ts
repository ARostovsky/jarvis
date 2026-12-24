// Tiered agent memory (see docs/ARCHITECTURE.md, "Agent memory"): the SDK settings every session
// carries, task folders shared by slug and inherited by sub-agents, the arbiter-only memory tools,
// the canUseTool guard on foreign memory dirs, the live-holder warning of memory_task_remove,
// the settings after a restart, and archive/restore.
// All agents run on the fake SDK, so every assert here is local and costs nothing.
import { execFileSync, spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, uniq, tmp, say, post, events, callTool, DATA, type Page } from '../helpers.ts';
import { GLOBAL_MEMORY_DIR, PORT as MAIN_PORT } from '../../playwright.config.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// What `option settings` says (e2e/fake-sdk.ts): the query option as JSON after "settings=". Same for allowedTools.
const settingsTexts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId && typeof e.text === 'string' && (e.text as string).startsWith('settings=')).map((e) => e.text as string);
const settingsOf = (ws: string, agentId: string) => JSON.parse(settingsTexts(ws, agentId).at(-1)!.slice('settings='.length)) as { autoMemoryEnabled: boolean; autoMemoryDirectory: string };
const toolsTexts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId && typeof e.text === 'string' && (e.text as string).startsWith('allowedTools=')).map((e) => e.text as string);
const toolsOf = (ws: string, agentId: string) => JSON.parse(toolsTexts(ws, agentId).at(-1)!.slice('allowedTools='.length)) as string[];

type SpawnInput = { name: string; task: string } & Record<string, unknown>;
async function spawnA(page: Page, ws: string, spec: SpawnInput) {
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify(spec)}`);
  const a = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === spec.name)?.agent;
  await expect.poll(() => a()).toBeTruthy();
  return a() as { id: string; name: string };
}
async function agentSettings(page: Page, ws: string, spec: SpawnInput) {
  const a = await spawnA(page, ws, spec);
  await expect.poll(() => settingsTexts(ws, a.id).length, { timeout: 10_000 }).toBeGreaterThan(0);
  return settingsOf(ws, a.id);
}

const gitRepo = () => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return repo;
};

// ---- global memory promotes: the staging gate ----
// A promote into the global tier stages a copy and waits for the user's approve or reject; the file
// lands in the throwaway global dir the config points the server at (never the real one).
const STAGING = () => join(DATA, 'memory-promote-staging');
const globalFile = (name: string) => join(GLOBAL_MEMORY_DIR, name);
const listed = async (page: Page) => ((await (await page.request.get('/api/memory-promotes')).json()).proposals ?? []) as { name: string; hash: string }[];
// Stages one promote from the arbiter of `ws` and returns what the tool said. The page must be open: the
// approval card rides the memory_promote_proposed event.
const stageGlobal = async (page: Page, ws: string, name: string) => {
  const src = join(DATA, 'workspaces', ws, 'promote-src.md');
  writeFileSync(src, `# rule\nthe ${name} rule\n`);
  const r = JSON.parse(await callTool(page, ws, 'memory_promote', { file: src, to: 'global', name: `${name}.md`, summary: `${name} summary` })) as { staged: boolean; name: string; hash: string; id: string };
  expect(r.staged).toBe(true);
  expect(r.name).toBe(`${name}.md`);
  expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(r.id).toBe(`${r.name}-${r.hash.slice(0, 16)}`);
  return r;
};
// Nothing staged may survive a test: the staging area is server-wide, shared with the next spec on this worker.
// Tolerant on purpose: the restart describe stops its server in its own afterEach.
test.afterEach(async ({ page }) => {
  try {
    for (const p of await listed(page)) await post(page, '/api/memory-promotes/reject', { name: p.name, hash: p.hash });
  } catch { /* the server is down: nothing to clean */ }
});

test('memory settings per tier: the arbiter gets the workspace dir, an agent with a repo the project dir', async ({ page }) => {
  const ws = await createWs(page, uniq('memtier'));
  await say(page, ws, 'option settings');
  await expect.poll(() => settingsTexts(ws, 'arbiter').length).toBeGreaterThan(0);
  const s = settingsOf(ws, 'arbiter');
  expect(s.autoMemoryEnabled).toBe(true);
  expect(s.autoMemoryDirectory).toBe(join(DATA, 'workspaces', ws, 'memory'));

  const p = await agentSettings(page, ws, { name: 'proj', task: 'option settings', repo: gitRepo() });
  expect(p.autoMemoryEnabled).toBe(true);
  expect(p.autoMemoryDirectory.startsWith(`${join(DATA, 'memory', 'projects')}/`)).toBe(true);
  expect(p.autoMemoryDirectory).toMatch(/[a-z0-9-]+-[0-9a-f]{8}$/); // the repo key: slug plus hash8
});

test('agents spawned with the same memoryTask share one task dir, a different slug gets another', async ({ page }) => {
  const ws = await createWs(page, uniq('memtask'));
  const s1 = await agentSettings(page, ws, { name: 'a1', task: 'option settings', memoryTask: 'fix-login' });
  const s2 = await agentSettings(page, ws, { name: 'a2', task: 'option settings', memoryTask: 'fix-login' });
  const s3 = await agentSettings(page, ws, { name: 'b1', task: 'option settings', memoryTask: 'other-fix' });
  expect(s1.autoMemoryDirectory).toBe(join(DATA, 'workspaces', ws, 'memory-tasks', 'fix-login'));
  expect(s2.autoMemoryDirectory).toBe(s1.autoMemoryDirectory);
  expect(s3.autoMemoryDirectory).toBe(join(DATA, 'workspaces', ws, 'memory-tasks', 'other-fix'));
});

test('a lead passes its memoryTask down to its sub-agents', async ({ page }) => {
  const ws = await createWs(page, uniq('memlead'));
  const boss = await spawnA(page, ws, { name: 'boss', lead: true, memoryTask: 'lead-share', task: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'sub', task: 'option settings' })}\noption settings` });
  const sub = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'sub')?.agent as { id: string } | undefined;
  await expect.poll(() => sub()).toBeTruthy();
  await expect.poll(() => settingsTexts(ws, boss.id).length, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect.poll(() => settingsTexts(ws, sub()!.id).length, { timeout: 10_000 }).toBeGreaterThan(0);
  const shared = join(DATA, 'workspaces', ws, 'memory-tasks', 'lead-share');
  expect(settingsOf(ws, boss.id).autoMemoryDirectory).toBe(shared);
  expect(settingsOf(ws, sub()!.id).autoMemoryDirectory).toBe(shared);
});

test('memory_promote copies a file into the workspace tier and keeps a one-line index', async ({ page }) => {
  const name = uniq('mempromote');
  const ws = await createWs(page, name);
  const src = join(DATA, 'workspaces', ws, 'promote-src.md');
  const content = '# rule\nbe kind to the runner\n';
  writeFileSync(src, content);
  const memory = join(DATA, 'workspaces', ws, 'memory');
  const r = JSON.parse(await callTool(page, ws, 'memory_promote', { file: src, to: 'workspace', name: 'rule-one.md', summary: 'first summary' })) as { target: string; name: string };
  expect(r).toEqual({ target: join(memory, 'rule-one.md'), name: 'rule-one.md' });
  expect(readFileSync(join(memory, 'rule-one.md'), 'utf8')).toBe(content);
  expect(readFileSync(join(memory, 'MEMORY.md'), 'utf8')).toBe('- [rule-one](rule-one.md) - first summary\n');
  await callTool(page, ws, 'memory_promote', { file: src, to: 'workspace', name: 'rule-one.md', summary: 'second summary' });
  expect(readFileSync(join(memory, 'rule-one.md'), 'utf8')).toBe(content); // the copy keeps the source content
  expect(readFileSync(join(memory, 'MEMORY.md'), 'utf8')).toBe('- [rule-one](rule-one.md) - second summary\n'); // one line, replaced
  await open(page, name); // a workspace-tier promote is done at once: no approval card waits
  await expect(page.locator('#askPanes .ask-pane[data-memory-promote]')).toHaveCount(0);
  expect(await listed(page)).toEqual([]);
});

test('memory_promote to global stages the file and shows the approval card, the tier stays untouched', async ({ page }) => {
  const name = uniq('memstage');
  const ws = await createWs(page, name);
  await open(page, name);
  const r = await stageGlobal(page, ws, uniq('rule-stage'));
  const card = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  await expect(card).toBeVisible();
  await expect(card).toContainText(`Global memory: ${r.name}`);
  await expect(card).toContainText(`${r.name.replace('.md', '')} summary`);
  await expect(card).toContainText(`From workspace ${name}`);
  await expect(card.locator('pre')).toContainText(`the ${r.name.replace('.md', '')} rule`); // the staged text is on the card before Approve works
  await expect(card.getByRole('button', { name: 'Approve' })).toBeEnabled();
  expect(existsSync(globalFile(r.name))).toBe(false); // nothing in the global tier before the click
  expect(existsSync(join(STAGING(), r.id, r.name))).toBe(true); // the staged copy waits
  const props = await listed(page);
  expect(props).toHaveLength(1);
  expect(props[0]).toMatchObject({ name: r.name, hash: r.hash, from: ws, ws });
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveAttribute('title', 'Settings, 1 proposal waiting for approval');
});

test('Approve moves the staged copy into the global tier, drops the card and tells the arbiter', async ({ page }) => {
  const name = uniq('memapprove');
  const ws = await createWs(page, name);
  await open(page, name);
  // The throwaway global tier is shared by every test of the worker server, and each approved promote
  // leaves its index line behind for the server's lifetime (a repeat of this file included): assert on
  // our line alone by starting the index empty. The dir itself appears with the first approve.
  mkdirSync(GLOBAL_MEMORY_DIR, { recursive: true });
  writeFileSync(join(GLOBAL_MEMORY_DIR, 'MEMORY.md'), '');
  const r = await stageGlobal(page, ws, uniq('rule-approve'));
  const card = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  await expect(card).toBeVisible();
  expect((await post(page, '/api/memory-promotes/approve', { name: r.name, hash: r.hash })).ok()).toBe(true);
  await expect(card).toHaveCount(0); // the decided event removed the card
  expect(readFileSync(globalFile(r.name), 'utf8')).toBe(`# rule\nthe ${r.name.replace('.md', '')} rule\n`);
  expect(readFileSync(join(GLOBAL_MEMORY_DIR, 'MEMORY.md'), 'utf8')).toBe(`- [${r.name.replace('.md', '')}](${r.name}) - ${r.name.replace('.md', '')} summary\n`);
  expect(existsSync(join(STAGING(), r.id))).toBe(false); // the staging folder is gone
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === 'system' && e.text.startsWith(`[memory] The user approved the global promote of ${r.name}`))).toBe(true);
});

test('Reject with a reason drops the staged copy, installs nothing and tells the arbiter', async ({ page }) => {
  const name = uniq('memreject');
  const ws = await createWs(page, name);
  await open(page, name);
  const r = await stageGlobal(page, ws, uniq('rule-reject'));
  const card = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  await expect(card).toBeVisible();
  expect((await post(page, '/api/memory-promotes/reject', { name: r.name, hash: r.hash, reason: 'too narrow for the global tier' })).ok()).toBe(true);
  await expect(card).toHaveCount(0);
  expect(existsSync(join(STAGING(), r.id))).toBe(false);
  expect(existsSync(globalFile(r.name))).toBe(false);
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === 'system' && e.text.startsWith(`[memory] The user rejected the global promote of ${r.name}`))).toBe(true);
  const notes = events(ws).filter((e) => e.type === 'routed' && e.from === 'system' && typeof e.text === 'string' && e.text.includes('rejected the global promote'));
  expect(notes.at(-1)?.text).toContain('too narrow for the global tier'); // the user's words ride along
  expect(notes.at(-1)?.text).toContain('Do not propose it again unchanged');
});

test('the promote pane of the ask dialog shows the staged file and approves it', async ({ page }) => {
  const name = uniq('mempane');
  const ws = await createWs(page, name);
  await open(page, name);
  const r = await stageGlobal(page, ws, uniq('rule-pane'));
  const pane = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
  await expect(pane).toBeVisible(); // the pending promote is the ask dialog's pane
  await expect(pane).toContainText(r.name);
  await expect(pane.locator('.mp-text')).toContainText(`the ${r.name.replace('.md', '')} rule`); // the staged text loads with the pane
  await expect(pane.getByRole('button', { name: 'Approve' })).toBeEnabled();
  await pane.getByRole('button', { name: 'Approve' }).click();
  await expect(pane).toHaveCount(0); // decided: the pane is gone
  expect(readFileSync(globalFile(r.name), 'utf8')).toBe(`# rule\nthe ${r.name.replace('.md', '')} rule\n`);
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === 'system' && e.text.includes(`[memory] The user approved the global promote of ${r.name}`))).toBe(true);
});

test('memory_task_remove deletes the task dir and lists its files, with no warning once the agent is idle', async ({ page }) => {
  const ws = await createWs(page, uniq('memremove'));
  const dir = join(DATA, 'workspaces', ws, 'memory-tasks', 'remove-me');
  const tidy = await spawnA(page, ws, { name: 'tidy', memoryTask: 'remove-me', task: `write ${join(dir, 'note.md')} tidy note\nsay tidy done` });
  await expect.poll(() => existsSync(join(dir, 'note.md'))).toBe(true); // the agent's write created its own memory dir
  await expect.poll(() => events(ws).some((e) => e.type === 'result' && e.agentId === tidy.id)).toBe(true); // its turn ended: not live any more
  const r = JSON.parse(await callTool(page, ws, 'memory_task_remove', { task: 'remove-me' })) as { removed: string[] };
  expect(r).toEqual({ removed: ['note.md'] }); // no warning key rides along
  expect(existsSync(dir)).toBe(false);
});

test('memory_task_remove stays allowed while a live agent holds the slug and warns about it', async ({ page }) => {
  const ws = await createWs(page, uniq('memwarn'));
  const dir = join(DATA, 'workspaces', ws, 'memory-tasks', 'live-task');
  const busy = await spawnA(page, ws, { name: 'busy', memoryTask: 'live-task', task: `write ${join(dir, 'note.md')} busy note\nsleep 20000` });
  await expect.poll(() => existsSync(join(dir, 'note.md'))).toBe(true); // the write ran, the sleep holds the turn: the agent is live
  const r = JSON.parse(await callTool(page, ws, 'memory_task_remove', { task: 'live-task' })) as { removed: string[]; warning: string };
  expect(r.removed).toEqual(['note.md']); // removal happens, it is not refused
  expect(r.warning).toContain(busy.id); // the warning names the live agent
  expect(r.warning).toContain('recreate the folder'); // and says why it may come back
});

test('the memory tools ride in allowedTools for the arbiter only', async ({ page }) => {
  const ws = await createWs(page, uniq('memtools'));
  await say(page, ws, 'option allowedTools');
  await expect.poll(() => toolsTexts(ws, 'arbiter').length).toBeGreaterThan(0);
  expect(toolsOf(ws, 'arbiter')).toEqual(expect.arrayContaining(['mcp__jarvis__memory_promote', 'mcp__jarvis__memory_task_remove']));
  const a = await spawnA(page, ws, { name: 'plain', task: 'option allowedTools' });
  await expect.poll(() => toolsTexts(ws, a.id).length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(toolsOf(ws, a.id)).not.toContain('mcp__jarvis__memory_promote');
  expect(toolsOf(ws, a.id)).not.toContain('mcp__jarvis__memory_task_remove');
});

test('the guard denies Write into foreign and global memory dirs, the own dir asks and allows', async ({ page }) => {
  const name = uniq('memdeny');
  const ws = await createWs(page, name);
  await open(page, name); // the ask of the own-dir write is approved in the UI (an ask event is transient, never logged)
  const own = join(DATA, 'workspaces', ws, 'memory', 'own.md');
  const foreign = join(DATA, 'workspaces', uniq('ghostws'), 'memory', 'x.md');
  const globalDir = GLOBAL_MEMORY_DIR; // path logic only: nothing is ever written; the test server's global tier is the throwaway dir
  const staging = join(STAGING(), 'staged-0011223344556677', 'smuggle.md'); // the promote staging store is just as foreign
  const msg = 'That memory folder is not yours: it is writable only through memory_promote.';
  await say(page, ws,
    `perm Write ${JSON.stringify({ file_path: foreign, content: 'x' })}`,
    `perm Write ${JSON.stringify({ file_path: join(globalDir, 'g.md'), content: 'x' })}`,
    `perm Write ${JSON.stringify({ file_path: staging, content: 'x' })}`,
    `perm Write ${JSON.stringify({ file_path: own, content: 'x' })}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().filter((t) => t === `deny ${msg}`).length).toBe(3); // foreign, global and staging, all denied
  const card = page.locator('#askPanes .ask-pane');
  await expect(card).toHaveCount(1); // only the own dir reaches the ask flow
  await card.getByRole('button', { name: 'ALLOW' }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => texts().some((t) => t.startsWith('allow ') && t.includes('own.md'))).toBe(true);
});

test('archive moves memory and memory-tasks with the workspace, restore moves them back', async ({ page }) => {
  const ws = await createWs(page, uniq('memarch'));
  const wdir = join(DATA, 'workspaces', ws);
  mkdirSync(join(wdir, 'memory'), { recursive: true });
  writeFileSync(join(wdir, 'memory', 'keep.md'), 'keep\n');
  mkdirSync(join(wdir, 'memory-tasks', 'arch-task'), { recursive: true });
  writeFileSync(join(wdir, 'memory-tasks', 'arch-task', 'note.md'), 'note\n');
  const project = join(DATA, 'memory', 'projects', 'sentinel-00000000'); // the project tier stays where it is
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'f.md'), 'untouched\n');
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  expect(existsSync(join(DATA, 'archive', ws, 'memory', 'keep.md'))).toBe(true);
  expect(existsSync(join(DATA, 'archive', ws, 'memory-tasks', 'arch-task', 'note.md'))).toBe(true);
  expect(existsSync(wdir)).toBe(false);
  expect(readFileSync(join(project, 'f.md'), 'utf8')).toBe('untouched\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  expect(readFileSync(join(wdir, 'memory', 'keep.md'), 'utf8')).toBe('keep\n');
  expect(readFileSync(join(wdir, 'memory-tasks', 'arch-task', 'note.md'), 'utf8')).toBe('note\n');
});

// A restart needs a server of its own with its own data dir (the resume.spec.ts pattern): the shared
// worker server must keep running for the parallel specs.
test.describe('after a restart', () => {
  const PORT = MAIN_PORT + 1002;
  const URL = `http://127.0.0.1:${PORT}`;
  const data = tmp('memrestart');
  const cfg = tmp('memrestartCfg');
  writeServerConfigs(data);
  let server: ChildProcess | undefined;
  test.use({ baseURL: URL, cutStream: true }); // the test stops the server under the open page

  async function start() {
    server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: cfg, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_GLOBAL_MEMORY_DIR: join(data, 'global-memory') }, stdio: 'ignore' });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  }
  async function stop() {
    if (!server || server.exitCode !== null) return;
    const exit = once(server, 'exit');
    server.kill();
    await exit;
  }
  test.afterEach(stop);

  const events2 = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
  const postO = (page: Page, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });

  test('a task-scoped agent keeps its memoryTask on its session settings after a restart', async ({ page }) => {
    await start();
    const name = uniq('memrestart');
    const ws = (await (await postO(page, '/api/workspaces', { name })).json()).id;
    await open(page, name);
    await postO(page, '/api/say', { ws, text: 'tool mcp__jarvis__spawn_agent {"name":"keeper","task":"say keeper ready","memoryTask":"persist-task"}' });
    const keeper = () => events2(ws).find((e) => e.type === 'spawned' && e.agent.name === 'keeper')?.agent as { id: string } | undefined;
    await expect.poll(() => keeper()).toBeTruthy();
    await expect.poll(() => events2(ws).some((e) => e.type === 'result' && e.agentId === keeper()!.id)).toBe(true);

    await page.goto('about:blank'); // no reconnect errors from the open page while the server is down
    await stop();
    await start();
    await open(page, name);
    await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
    await postO(page, '/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: keeper()!.id, message: 'option settings' })}` });
    const settings = () => events2(ws).filter((e) => e.type === 'text' && e.agentId === keeper()!.id && typeof e.text === 'string' && (e.text as string).startsWith('settings=')).map((e) => e.text as string);
    await expect.poll(() => settings().length, { timeout: 10_000 }).toBeGreaterThan(0);
    const s = JSON.parse(settings().at(-1)!.slice('settings='.length));
    expect(s.autoMemoryEnabled).toBe(true);
    expect(s.autoMemoryDirectory).toBe(join(data, 'jarvis', 'workspaces', ws, 'memory-tasks', 'persist-task'));
  });

  test('a staged global promote survives a restart: still listed, the card replays, approve works', async ({ page }) => {
    await start();
    const name = uniq('memrestartstage');
    const ws = (await (await postO(page, '/api/workspaces', { name })).json()).id;
    await open(page, name);
    const src = join(data, 'jarvis', 'workspaces', ws, 'promote-src.md');
    writeFileSync(src, '# rule\nthe restart rule\n');
    const results = () => events2(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter');
    const before = results().length;
    await postO(page, '/api/say', { ws, text: `tool mcp__jarvis__memory_promote ${JSON.stringify({ file: src, to: 'global', name: 'restart-rule.md', summary: 'survives a restart' })}\nresult` });
    await expect.poll(() => results().length).toBeGreaterThan(before);
    const r = JSON.parse(results().at(-1)!.text as string) as { staged: boolean; name: string; hash: string; id: string };
    expect(r.staged).toBe(true);
    const card = page.locator(`#askPanes .ask-pane[data-memory-promote="${r.name}"]`);
    await expect(card).toBeVisible();
    await expect(existsSync(join(data, 'jarvis', 'memory-promote-staging', r.id))).toBe(true); // the staged copy waits on disk, not in memory

    await page.goto('about:blank'); // no reconnect errors from the open page while the server is down
    await stop();
    await start();
    await open(page, name);
    await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
    const listed = await (await page.request.get('/api/memory-promotes')).json() as { proposals: { name: string; hash: string }[] };
    expect(listed.proposals).toEqual([expect.objectContaining({ name: r.name, hash: r.hash })]); // the list is rebuilt from the staging store
    await expect(card).toHaveCount(1); // the replayed event log rebuilds the promote pane, like a runner card
    await expect(page.locator('#askDlg')).not.toBeVisible(); // a replayed item docks quietly, no auto-open
    await page.locator('#askPill').click(); // the pill holds it
    await expect(card).toBeVisible();
    await expect(card.locator('pre')).toContainText('the restart rule'); // the staged file still loads
    expect((await postO(page, '/api/memory-promotes/approve', { name: r.name, hash: r.hash })).ok()).toBe(true); // the flow works end to end
    await expect(card).toHaveCount(0);
    expect(readFileSync(join(data, 'global-memory', 'restart-rule.md'), 'utf8')).toBe('# rule\nthe restart rule\n');
    expect(existsSync(join(data, 'jarvis', 'memory-promote-staging', r.id))).toBe(false);
  });
});
