// The conflict watcher pairs a branch only with LIVE lanes (laneLive, the sweep's idleSince clock and TTL): an
// agent that went idle or error longer than agentIdleTtlMinutes ago is stale, its branch conflicts are never told.
// Here the TTL is 1 minute (the default is 90; 0 keeps the old every-non-stopped filter). `old` commits a
// conflicting edit and ends its turn with an error (so it is not held running by its sleeping child): with the
// child still working the sweep can never stop `old` (liveChildren), so when `right` later commits the opposing
// edit and NO conflict notice names `old`, only the watcher's own stale-lane filter can have excluded it. A
// message revives `old` (laneLive: working beats the stale clock), and the still-conflicting pair is told.
// Runs on a server of its own.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { writeSquadsFile } from '../write-squads-file.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';

const URL = `http://127.0.0.1:${MAIN_PORT + 2600}`;
const data = tmp('conflicts-idle');
let server: ChildProcess | undefined;
test.use({ baseURL: URL });
test.beforeAll(async () => {
  writeSquadsFile(data, { agentIdleTtlMinutes: 1 }); // the knob is read live per check, like the sweep's
  server = spawnProc(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(MAIN_PORT + 2600), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));

test('a lane idle or error past the TTL is never a conflict partner; a message revives it and the pair is told', async ({ page }) => {
  test.setTimeout(150_000); // the TTL is one minute and the child sleeps past it
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  writeFileSync(join(repo, 'f.txt'), 'one\ntwo\nthree\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const ws = await (await post(page, '/api/workspaces', { name: uniq('conflicts-idle'), project: repo })).json().then((r: any) => r.id);
  const say = (text: string) => post(page, '/api/say', { ws, text });
  const agentOf = (name: string) => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const told = () => events(ws).filter((e) => e.type === 'routed' && e.to === 'arbiter' && String(e.text).startsWith('[merge conflict ahead]'));
  const lastStatus = (id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status;
  const spawn = (name: string, task: string, lead = false) => say(`tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task, lead })}`);
  const commit = (file: string, text: string) => `bash printf '${text}' > ${file} && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm ${file}`;

  // `old` leaves a sleeping child first (a live child keeps the sweep off `old`, and the child's branch, cut
  // before `old` commits, has no commits of its own: a silent pair partner), commits the left edit and fails its
  // turn: error, not held (a held parent would stay running and live).
  expect((await spawn('old', `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'kid', task: 'sleep 80000' })}\n${commit('f.txt', 'one\\nOLD\\nthree\\n')}\nfail error_during_execution`, true)).ok()).toBe(true);
  await expect.poll(() => agentOf('old')?.id).toBeTruthy();
  const old = agentOf('old')!.id;
  const errAt = () => events(ws).filter((e) => e.type === 'status' && e.agentId === old && e.status === 'error').at(-1)?.at;
  await expect.poll(errAt).toBeTruthy();
  await expect.poll(() => agentOf('kid')?.id).toBeTruthy();
  expect(lastStatus(agentOf('kid')!.id)).toBe('running'); // still working: `old` stays sweep-exempt (liveChildren)
  // Let the error age past the TTL, then have `right` commit the opposing edit.
  await page.waitForTimeout(Math.max(0, 62_000 - (Date.now() - errAt()!)));
  expect((await spawn('right', `${commit('f.txt', 'one\\nRIGHT\\nthree\\n')}\nsay right done`)).ok()).toBe(true);
  await expect.poll(() => agentOf('right')?.id).toBeTruthy();
  await expect.poll(() => lastStatus(agentOf('right')!.id)).toBe('idle'); // the check ran before the idle flip
  expect(lastStatus(old)).toBe('error'); // never stopped: only the watcher's filter can have excluded it
  expect(told()).toHaveLength(0);

  // A message makes `old` working again (laneLive: working beats the stale clock): the pair is told once.
  expect((await say(`tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: old, message: commit('f.txt', 'one\\nOLD2\\nthree\\n') })}`)).ok()).toBe(true);
  await expect.poll(() => told().length).toBe(1);
  expect(told()[0].text).toContain(`jarvis/${old}`);
  expect(told()[0].text).toContain(`jarvis/${agentOf('right')!.id}`);
  expect(told()[0].text).toContain('f.txt');
});
