import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, uniq, tmp, type Page } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// The git work at the end of an agent turn is async. A `git` wrapper that sleeps on `status` and `merge-tree` widens that window; a stop, delete or archive that lands inside it must win.
const SLOW_S = 2;
function slowGit() {
  const bin = tmp('slowgit'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do case "$a" in status|merge-tree) sleep ${SLOW_S};; esac; done\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  return bin;
}

// A `git` wrapper whose `status` and `merge-tree` calls wait for the test: call N touches enter.N, runs once go.N exists, then touches done.N.
function gatedGit() {
  const bin = tmp('gatedgit'), dir = tmp('gates'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh
D=${dir}
hit=0; for a in "$@"; do case "$a" in status|merge-tree) hit=1;; esac; done
[ $hit = 0 ] && exec ${real} "$@"
while ! mkdir $D/lock 2>/dev/null; do sleep 0.01; done
n=$(( $(cat $D/n 2>/dev/null || echo 0) + 1 )); echo $n > $D/n; rmdir $D/lock
touch $D/enter.$n
while [ ! -e $D/go.$n ]; do sleep 0.02; done
${real} "$@"; rc=$?
touch $D/done.$n; exit $rc
`);
  chmodSync(join(bin, 'git'), 0o755);
  return { bin, dir };
}

async function setup(page: Page, gated?: { bin: string }) {
  const data = tmp('turnend'), port = MAIN_PORT + 1400, url = `http://127.0.0.1:${port}`, repo = tmp('turnrepo'), serverLog = join(data, 'server.log');
  // A gate that always fails: a report that carries no gate line is one that bypassed it.
  writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
  const server: ChildProcess = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(port), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_TELEGRAM: '0', JARVIS_SLOW_EXEC_MS: '0', JARVIS_VERIFY_GATE: JSON.stringify({ [repo]: 'exit 1' }), PATH: `${gated?.bin ?? slowGit()}${delimiter}${process.env.PATH}` }, stdio: ['ignore', 'ignore', openSync(serverLog, 'w')] });
  await expect.poll(() => fetch(`${url}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const stop = async () => { if (server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  const headers = { origin: url };
  const api = (path: string, data: object) => page.request.post(`${url}${path}`, { headers, data });
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  writeFileSync(join(repo, 'f.txt'), 'one\ntwo\nthree\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const ws = (await (await api('/api/workspaces', { name: uniq('turnend'), project: repo })).json()).id as string;
  const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const commit = (file: string, text: string) => `bash printf '${text}' > ${file} && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm ${file}`;
  const spawnAgent = async (name: string, task: string) => {
    await api('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}` });
    await expect.poll(() => log().find((e) => e.type === 'spawned' && e.agent.name === name)?.agent.id).toBeTruthy();
    const id = log().find((e) => e.type === 'spawned' && e.agent.name === name).agent.id as string;
    await expect.poll(() => log().some((e) => e.type === 'result' && e.agentId === id)).toBe(true); // emitted before the slow git work
    return id;
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const get = (path: string) => page.request.get(`${url}${path}`);
  return { api, get, ws, log, serverLog: () => readFileSync(serverLog, 'utf8'), commit, spawnAgent, stop, settle: () => sleep((SLOW_S * 3 + 1) * 1000) };
}

test('an agent stopped or deleted during the async turn end keeps that state and sends no finished report', async ({ page }) => {
  test.setTimeout(60_000);
  const t = await setup(page);
  try {
    const stopped = await t.spawnAgent('stopme', `${t.commit('a.txt', 'a\\n')}\nsay VERDICT: verified\nsay done`);
    expect((await t.api('/api/stop', { ws: t.ws, id: stopped })).ok()).toBe(true);
    const gone = await t.spawnAgent('deleteme', `${t.commit('b.txt', 'b\\n')}\nsay done`);
    expect((await t.api('/api/delete', { ws: t.ws, id: gone, dirty: 'discard' })).ok()).toBe(true);
    await t.settle();
    const log = t.log();
    const statuses = (id: string) => log.filter((e) => e.type === 'status' && e.agentId === id).map((e) => e.status);
    expect(statuses(stopped).at(-1)).toBe('stopped');
    expect(log.some((e) => e.type === 'routed' && e.from === stopped && e.to === 'arbiter' && String(e.text).includes('finished'))).toBe(false);
    const removedAt = log.findIndex((e) => e.type === 'removed' && e.agentId === gone);
    expect(removedAt).toBeGreaterThan(-1);
    expect(log.slice(removedAt).filter((e) => ['status', 'result', 'routed'].includes(e.type) && (e.agentId === gone || e.from === gone))).toHaveLength(0);
  } finally {
    await t.stop();
  }
});

test('a stopped Jarvis is not given the conflict note that a check finished after the stop', async ({ page }) => {
  test.setTimeout(60_000);
  const t = await setup(page);
  try {
    await t.spawnAgent('left', `${t.commit('f.txt', 'one\\nLEFT\\nthree\\n')}\nsay left done`);
    await t.settle();
    await t.spawnAgent('right', `${t.commit('f.txt', 'one\\nRIGHT\\nthree\\n')}\nsay right done`);
    expect((await t.api('/api/stop', { ws: t.ws, id: 'arbiter' })).ok()).toBe(true);
    const stoppedAt = t.log().length;
    await t.settle();
    const after = t.log().slice(stoppedAt);
    expect(after.some((e) => e.type === 'routed' && e.to === 'arbiter' && String(e.text).startsWith('[merge conflict ahead]'))).toBe(false);
    expect(after.some((e) => e.type === 'status' && e.agentId === 'arbiter' && e.status !== 'stopped')).toBe(false);
  } finally {
    await t.stop();
  }
});

test('a message during the turn-end git work cancels the finished report and the gate is not bypassed', async ({ page }) => {
  test.setTimeout(60_000);
  const t = await setup(page);
  try {
    const id = await t.spawnAgent('msgmid', `${t.commit('a.txt', 'a\\n')}\nsay VERDICT: verified\nsay first`);
    expect((await t.api('/api/send', { ws: t.ws, id, text: 'say second' })).ok()).toBe(true); // the turn-end git work still runs: the status calls sleep
    await expect.poll(() => t.log().filter((e) => e.type === 'result' && e.agentId === id).length, { timeout: 15_000 }).toBe(2);
    await t.settle();
    const reports = t.log().filter((e) => e.type === 'routed' && e.from === id && e.to === 'arbiter').map((e) => String(e.text));
    expect(reports.filter((r) => r.includes('VERDICT: verified'))).toHaveLength(0); // the verified report of the first turn is dropped, not sent without its gate
    expect(t.log().some((e) => e.type === 'text' && e.agentId === id && String(e.text).startsWith('gate running'))).toBe(false);
    expect(t.log().filter((e) => e.type === 'status' && e.agentId === id).map((e) => e.status).at(-1)).toBe('idle');
  } finally {
    await t.stop();
  }
});

test('a stop in the turn-end git work, then a message within 5 s, leaves the next turn a normal one', async ({ page }) => {
  test.setTimeout(60_000);
  const t = await setup(page);
  try {
    const id = await t.spawnAgent('stopmsg', `${t.commit('a.txt', 'a\\n')}\nsay first`);
    expect((await t.api('/api/stop', { ws: t.ws, id })).ok()).toBe(true);
    expect((await t.api('/api/send', { ws: t.ws, id, text: 'say second' })).ok()).toBe(true);
    await t.settle();
    const log = t.log();
    expect(log.filter((e) => e.type === 'status' && e.agentId === id).map((e) => e.status).at(-1)).toBe('idle');
    expect(log.filter((e) => e.type === 'result' && e.agentId === id).length).toBe(2);
    // the finish events carry the header only, so the body reads through the unfold route (the sender's latest text)
    const fins = log.filter((e) => e.type === 'routed' && e.from === id && e.to === 'arbiter' && e.finish === true);
    expect(fins).toHaveLength(1); // the stopped turn's own report must not run after the restart
    expect(String(fins[0].text)).toContain('report 6 chars'); // the one finish names the second turn's reply (say second)
    expect((await (await t.get(`/api/report-text?ws=${t.ws}&from=${id}&pos=0`)).json()).text).toBe('second');
  } finally {
    await t.stop();
  }
});

test('a slow old turn-end finishing under a newer session does not clear its mark: stop and message again within 5 s', async ({ page }) => {
  test.setTimeout(90_000);
  const g = gatedGit(), t = await setup(page, g);
  const at = (what: string, n: number) => join(g.dir, `${what}.${n}`);
  const go = (n: number) => writeFileSync(at('go', n), '');
  try {
    const id = await t.spawnAgent('overlap', `${t.commit('a.txt', 'a\\n')}\nsay first`);
    const results = () => t.log().filter((e) => e.type === 'result' && e.agentId === id).length;
    await expect.poll(() => existsSync(at('enter', 1)), { timeout: 15_000 }).toBe(true); // the old pump is blocked in its git work
    expect((await t.api('/api/stop', { ws: t.ws, id })).ok()).toBe(true);
    expect((await t.api('/api/send', { ws: t.ws, id, text: `${t.commit('b.txt', 'b\\n')}\nsay second` })).ok()).toBe(true); // changes files too, so the new pump has git work as well
    await expect.poll(() => existsSync(at('enter', 2)), { timeout: 15_000 }).toBe(true); // the new pump is blocked too
    // Let the old pump finish all its git work (every call but the new pump's) and its conflict check log its line.
    const old = () => /slow checkConflicts \S+\/\S+ /.test(t.serverLog());
    const released = new Set<number>();
    await expect.poll(() => {
      for (let n = 1; n <= 20; n++) if (n !== 2 && existsSync(at('enter', n)) && !released.has(n)) (released.add(n), go(n));
      return old();
    }, { timeout: 20_000 }).toBe(true);
    for (const n of released) await expect.poll(() => existsSync(at('done', n)), { timeout: 15_000 }).toBe(true);
    expect(existsSync(at('done', 2))).toBe(false); // the new pump is still in its git work
    expect((await t.api('/api/stop', { ws: t.ws, id })).ok()).toBe(true);
    expect((await t.api('/api/send', { ws: t.ws, id, text: 'say third' })).ok()).toBe(true);
    for (let n = 2; n <= 20; n++) go(n); // release everything that follows
    await expect.poll(results, { timeout: 20_000 }).toBe(3);
    await expect.poll(() => t.log().filter((e) => e.type === 'status' && e.agentId === id).map((e) => e.status).at(-1), { timeout: 20_000 }).toBe('idle');
    expect(t.log().filter((e) => e.type === 'routed' && e.from === id && e.to === 'arbiter' && e.finish === true)).toHaveLength(1); // the two stopped turns never reported
    expect((await (await t.get(`/api/report-text?ws=${t.ws}&from=${id}&pos=0`)).json()).text).toBe('third'); // the third turn's report reached the arbiter
  } finally {
    await t.stop();
  }
});
