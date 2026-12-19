import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, openSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// A sub-agent's closing snapshot after a Bash call is async. A `git` wrapper that sleeps only on the snapshot's `status` (the one with --no-optional-locks; the commit's status has none) widens the window between the sub-agent's report and the claim of its file.
// The arbiter's report turn must not commit before that claim is in.
function slowSnapshots() {
  const bin = tmp('slowsnap'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do case "$a" in --no-optional-locks) sleep 1;; esac; done\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  return bin;
}

test('a sub-agent\'s notes file written by a script is committed although the closing snapshot is slow', async ({ request }) => {
  const data = tmp('claimrace'), notes = tmp('claimrace-notes'), port = MAIN_PORT + 1800, url = `http://127.0.0.1:${port}`;
  writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
  const server: ChildProcess = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(port), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_TELEGRAM: '0', PATH: `${slowSnapshots()}${delimiter}${process.env.PATH}` }, stdio: ['ignore', 'ignore', openSync(join(data, 'server.log'), 'w')] });
  try {
    await expect.poll(() => fetch(`${url}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
    const headers = { origin: url };
    const ws = (await (await request.post(`${url}/api/workspaces`, { headers, data: { name: uniq('claimrace'), notes } })).json()).id as string;
    const task = `write ptr.txt ${notes}\nbash sh -c 'echo helper > "$(cat ptr.txt)/via-script.md"'\nsay helper done`;
    expect((await request.post(`${url}/api/say`, { headers, data: { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'scripter', task })}` } })).ok()).toBe(true);
    const files = () => { try { return execFileSync('git', ['-C', notes, 'log', '--name-only', '--format=', '--no-renames'], { encoding: 'utf8', stdio: 'pipe' }); } catch { return ''; } };
    await expect.poll(files, { timeout: 20_000 }).toContain('via-script.md');
  } finally {
    if (server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; }
  }
});
