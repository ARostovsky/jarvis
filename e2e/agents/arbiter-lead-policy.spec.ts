import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, tmp, uniq, type Page } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// The lead-first delegation policy rides in the served arbiter prompt: `option systemPrompt` makes the fake SDK say
// the systemPrompt option back, and its append is the full arbiter prompt the server built.
const logOf = (data: string, ws: string) => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const saidPrompt = (data: string, ws: string) => logOf(data, ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter' && String(e.text).startsWith('systemPrompt=')).map((e) => e.text as string).at(-1);

async function startServer(page: Page, port: number, data: string) {
  writeServerConfigs(data); // a fresh data dir would otherwise create both configs from the templates, which point at the real home
  const url = `http://127.0.0.1:${port}`;
  const server: ChildProcess = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(port), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') }, stdio: 'ignore' });
  await expect.poll(() => fetch(`${url}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
  const stop = async () => { if (server.exitCode !== null) return; const exit = once(server, 'exit'); server.kill(); await exit; };
  return { url, stop };
}

test('the served arbiter prompt carries the lead-first rule and no longer the review-split sentence', async ({ page }) => {
  const data = tmp('leadpol'), port = MAIN_PORT + 1100;
  const server = await startServer(page, port, data);
  try {
    const headers = { origin: server.url };
    const ws = (await (await page.request.post(`${server.url}/api/workspaces`, { headers, data: { name: uniq('leadpol') } })).json()).id;
    await page.request.post(`${server.url}/api/say`, { headers, data: { ws, text: 'option systemPrompt' } });
    await expect.poll(() => saidPrompt(data, ws), { timeout: 15_000 }).toBeTruthy();
    const prompt = JSON.parse(saidPrompt(data, ws)!.slice('systemPrompt='.length)).append as string;
    // The lead-first rule: multi-part work goes to a lead, briefs stay small.
    expect(prompt).toContain('goes to one lead agent (lead=true), one per big area: the lead expands a few-lines brief (goal, constraints, acceptance criteria, paths) into sub-briefs, runs its own sub-agents and returns one report');
    expect(prompt).toContain('Never manage more than two plain agents for one goal: the third spawn is a lead.');
    expect(prompt).toContain('Keep briefs under about 1 KB: paths, constraints, acceptance criteria; a bigger task goes to a lead.');
    // The old review-split sentence is gone; the lead rule's "a review" example covers it.
    expect(prompt).not.toContain('Split a large review into one reviewer per diff area');
  } finally {
    await server.stop();
  }
});
