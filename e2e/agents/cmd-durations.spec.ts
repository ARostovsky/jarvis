// Command durations: a Bash tool call of an agent lands in the machine-wide command-durations.jsonl with only its
// normalized key (the exact command with environment-assignment tokens and a leading cd-compound prefix stripped, so
// an assignment value never lands in the file), cmd_estimate answers the stats of that command and unknown for one
// never run, and both tools are pre-approved for every agent. The file is shared by every workspace and spec of the
// server, so each test drives its own unique command key and asserts only its own entries.
import { test, expect, say, events, createWs, open, uniq, tmp, DATA } from '../helpers.ts';
import { basename } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = join(DATA, 'command-durations.jsonl');
const rows = () => existsSync(FILE) ? readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const mine = (key: string) => rows().filter((e) => e.key === key);
// One call per message: the answer is the result event after it whose text carries the tool's JSON.
const ask = async (page: import('@playwright/test').Page, ws: string, script: string): Promise<any> => {
  const before = events(ws).filter((e) => e.type === 'result').length;
  expect((await say(page, ws, `${script}\nresult`)).ok()).toBe(true);
  const answer = () => events(ws).filter((e) => e.type === 'result').slice(before).findLast((e) => typeof e.text === 'string' && e.text.trim().startsWith('{'))?.text;
  await expect.poll(answer, { timeout: 10_000 }).toBeTruthy();
  return JSON.parse(answer()!);
};

test('a Bash tool call lands in command-durations.jsonl with its stripped key and no assignment value', async ({ page }) => {
  const name = uniq('cmdd'), project = tmp('proj'), ws = await createWs(page, name, { project });
  await open(page, name);
  const raw = `API_TOKEN=sk-no-such-secret echo run ${name} --workers=4 /tmp/no-such-path/x`;
  const key = `echo run ${name} --workers=4 /tmp/no-such-path/x`; // the workspace name makes the key unique on the shared server
  expect((await say(page, ws, 'tooldelay 2100', `bash ${raw}`)).ok()).toBe(true);
  await expect.poll(() => mine(key), { timeout: 10_000 }).toHaveLength(1);
  const [e] = mine(key);
  expect(e.durS).toBeGreaterThanOrEqual(2.1); // the fake's tooldelay gives a deterministic wall time
  expect(e.ms).toBeGreaterThanOrEqual(2100);
  expect(e.project).toBe(basename(project)); // no cwd in the tool input: the workspace's project name
  expect(Object.keys(e).sort()).toEqual(['durS', 'key', 'ms', 'project', 't']); // no extra fields
  const text = JSON.stringify(e);
  expect(text).not.toContain('API_TOKEN'); // the assignment token and its value drop
  expect(text).not.toContain('sk-no-such-secret'); // an assignment value never reaches the file
});

test('cmd_estimate answers the stats of the recorded command and unknown for a never-run one', async ({ page }) => {
  const name = uniq('cmde'), ws = await createWs(page, name);
  await open(page, name);
  const key = `echo run ${name} --workers=4 /tmp/no-such-path/x`;
  expect((await say(page, ws, 'tooldelay 2100', `bash echo run ${name} --workers=4 /tmp/no-such-path/x`)).ok()).toBe(true);
  await expect.poll(() => mine(key), { timeout: 10_000 }).toHaveLength(1);
  const est = await ask(page, ws, 'tool mcp__jarvis__cmd_estimate ' + JSON.stringify({ command: `cd /abs/path && echo run ${name} --workers=4 /tmp/no-such-path/x` }));
  expect(est.count).toBeGreaterThanOrEqual(1); // the leading cd-compound prefix strips, the command then matches exactly
  expect(est.medianS).toBeGreaterThanOrEqual(2.1);
  expect(est.p90S).toBeGreaterThanOrEqual(2.1);
  expect(est.lastS).toBeGreaterThanOrEqual(2.1);
  const near = await ask(page, ws, 'tool mcp__jarvis__cmd_estimate ' + JSON.stringify({ command: `echo run ${name} --workers=5 /tmp/no-such-path/x` }));
  expect(near.count).toBe(0); // a differing flag value never pools
  expect(await ask(page, ws, 'tool mcp__jarvis__cmd_estimate ' + JSON.stringify({ command: 'cargo build --release' }))).toEqual({ count: 0, medianS: null, p90S: null, lastS: null }); // never run here
});

test('every agent has cmd_estimate next to host_load, pre-approved', async ({ page }) => {
  const name = uniq('cmdt'), ws = await createWs(page, name);
  await open(page, name);
  const task = ['option allowedTools', 'result', 'say done'].join('\n');
  expect((await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'helper', task })}`)).ok()).toBe(true);
  const spawned = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent;
  await expect.poll(() => spawned()?.id).toBeTruthy();
  await expect.poll(() => events(ws).find((e) => e.type === 'routed' && e.from === spawned()!.id)?.text, { timeout: 15_000 }).toBeTruthy(); // the finish line: the header only, the body behind the unfold
  const said = events(ws).filter((e) => e.type === 'text' && e.agentId === spawned()!.id).map((e) => e.text as string).join('\n');
  expect(said).toContain('mcp__jarvis__cmd_estimate'); // in the allowedTools the worker dumped, next to host_load
  expect(said).toContain('mcp__jarvis__host_load');
});
