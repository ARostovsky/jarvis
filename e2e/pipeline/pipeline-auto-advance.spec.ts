import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, tmp, uniq } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// auto_advance: a clean verified report of step a moves the item to step b without a turn of the arbiter; a failed gate or a truncated report goes to the arbiter. Own server: the gate comes from JARVIS_VERIFY_GATE, per project repo.
const PORT = MAIN_PORT + 1700, URL = `http://127.0.0.1:${PORT}`;
const data = tmp('pipe-aa'), flag = join(tmp('pipe-aa-flag'), 'fail');
const repo = (name: string) => {
  const r = tmp(`pipe-aa-${name}`), g = (...a: string[]) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); writeFileSync(join(r, 'f.txt'), 'x\n'); g('add', '.'); g('commit', '-qm', 'init');
  return r;
};
const repos = { ok: repo('ok'), gate: repo('gate'), long: repo('long') };
let server: ChildProcess;
test.beforeAll(async () => {
  // The gate fails while the flag file exists; it only runs for a turn that changed the worktree.
  const gate = Object.fromEntries(Object.values(repos).map((r) => [r, `test ! -e ${flag}`]));
  writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
  server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_VERIFY_GATE: JSON.stringify(gate), JARVIS_TELEGRAM: '0' }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${URL}/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; });

const post = (path: string, body: object) => fetch(`${URL}${path}`, { method: 'POST', headers: { origin: URL, 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function run(project: string, name: string, pad: string) {
  const pid = uniq(name).slice(0, 12), ws = (await (await post('/workspaces', { name: pid, project })).json()).id as string;
  const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
  const spec = join(tmp('pipe-aa-spec'), 'aa.yaml');
  writeFileSync(spec, `pipeline: ${pid}
version: 1
auto_advance: true
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: ${pid}a}
    prompt: |
      bash printf x > ${pid}.txt && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm work
      say VERDICT: verified
      say ${pad}
    on: {verified: b}
  b:
    agent: {name: ${pid}b}
    workdir: none
    prompt: "say VERDICT: verified"
    on: {verified: done}
`);
  await post('/say', { ws, text: `tool mcp__jarvis__pipeline_start ${JSON.stringify({ spec })}` });
  const named = (n: string) => log().find((e) => e.type === 'spawned' && e.agent.name === n)?.agent.id as string | undefined;
  await expect.poll(() => named(`${pid}a`)).toBeTruthy();
  const a = named(`${pid}a`)!;
  const toArbiter = () => log().filter((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter');
  return { log, named, pid, a, toArbiter };
}

test('a clean verified report moves the item to the next step without a message to the arbiter', async () => {
  const t = await run(repos.ok, 'aaok', 'done');
  await expect.poll(() => t.named(`${t.pid}b`)).toBeTruthy();
  expect(t.log().some((e) => e.type === 'pipeline_auto_advanced' && e.item === 'i1' && e.step === 'a' && e.to === 'b')).toBe(true);
  expect(t.toArbiter()).toHaveLength(0);
});

test('a failed server gate sends the report to the arbiter and moves nothing', async () => {
  writeFileSync(flag, '');
  try {
    const t = await run(repos.gate, 'aagate', 'done');
    await expect.poll(() => t.toArbiter().length).toBe(1);
    expect(t.toArbiter()[0].text).toContain('[server gate FAILED');
    expect(t.toArbiter()[0].text).toContain(`[pipeline ${t.pid}] "i1" step a`);
    expect(t.log().some((e) => e.type === 'pipeline_auto_advanced')).toBe(false);
    expect(t.named(`${t.pid}b`)).toBeUndefined();
  } finally { rmSync(flag, { force: true }); }
});

test('a truncated report goes to the arbiter and moves nothing', async () => {
  const t = await run(repos.long, 'aalong', 'x'.repeat(1500));
  await expect.poll(() => t.toArbiter().length).toBe(1);
  expect(t.toArbiter()[0].text).toContain('[TRUNCATED at');
  expect(t.log().some((e) => e.type === 'pipeline_auto_advanced')).toBe(false);
  expect(t.named(`${t.pid}b`)).toBeUndefined();
});
