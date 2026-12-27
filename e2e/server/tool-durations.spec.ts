import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, post, say, events, uniq, tmp, DATA } from '../helpers.ts';

// Per-tool-call durations: the tool line is in progress while the call runs, its wall time re-labels the same line
// when the result arrives, a call that dies with the server reads interrupted after a restore, and lines from
// before the feature render unchanged.

// Tool lines are behind the "Tool calls" view filter, off by default.
async function showTools(page: import('@playwright/test').Page) {
  await page.locator('#pview').click();
  await page.locator('#viewMenu label').filter({ hasText: 'Tool calls' }).locator('input').check();
  await page.locator('#pview').click();
}

test('a tool call is in progress on its line, then the same line carries its wall time, also after a reload', async ({ page }) => {
  const name = uniq('td');
  const id = await createWs(page, name);
  await open(page, name);
  await showTools(page);
  await say(page, id, 'tooldelay 2000', `write ${join(tmp('ttd'), 'f.txt')} hello`);
  const line = page.locator('#log .tool');
  await expect(line).toHaveCount(1);
  await expect(line.locator('.dur')).toHaveText(' · (in progress)'); // 2 s of fake tool delay leave time to see the label
  await expect.poll(() => events(id).filter((e) => e.type === 'tool_done')).toHaveLength(1);
  const [done] = events(id).filter((e) => e.type === 'tool_done');
  expect(done.ms).toBeGreaterThanOrEqual(1500); // the wall time of the call, measured between the server's blocks
  expect(done.toolUseId).toBe(events(id).find((e) => e.type === 'tool').toolUseId);
  await expect(line.locator('.dur')).toHaveText(/^ · \d+\.\d s$/);
  await expect(line).toHaveCount(1); // the done re-labels its line, it never adds one
  await open(page, name); // a reload rebuilds the line from the persisted pair, not from client state
  await expect(page.locator('#log .tool')).toHaveCount(1);
  await expect(page.locator('#log .tool .dur')).toHaveText(/^ · \d+\.\d s$/);
});

test('a stop mid-call marks the tool call interrupted, not in progress forever', async ({ page }) => {
  const name = uniq('tds');
  const id = await createWs(page, name);
  await open(page, name);
  await showTools(page);
  await say(page, id, 'perm AskUserQuestion {}'); // the call blocks on its permission ask, so it is still running
  const line = page.locator('#log .tool');
  await expect(line).toHaveCount(1);
  await expect(line.locator('.dur')).toHaveText(' · (in progress)');
  expect((await post(page, '/api/stop', { ws: id, id: 'arbiter' })).ok()).toBe(true);
  await expect.poll(() => events(id).some((e) => e.type === 'tool_done' && e.ms == null)).toBe(true);
  await expect(line.locator('.dur')).toHaveText(' · (interrupted)');
  await expect(line).toHaveCount(1);
});

test('a call that died with a crashed server reads interrupted after a restore, a pre-feature tool line renders unchanged', async ({ page }) => {
  const name = uniq('tdr');
  const id = await createWs(page, name);
  // No SDK session ever starts: the log is written by hand, as one a crashed server left behind.
  expect((await post(page, '/api/workspaces/archive', { ws: id })).ok()).toBe(true);
  const agent = { id: 'helper', name: 'helper', task: '', cwd: tmp('ag'), status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' };
  const f = join(DATA, 'archive', id, 'events.jsonl');
  appendFileSync(f, JSON.stringify({ type: 'spawned', at: Date.now(), agent }) + '\n');
  appendFileSync(f, JSON.stringify({ type: 'tool', at: Date.now(), agentId: 'helper', name: 'Write', input: { file_path: '/tmp/x' } }) + '\n'); // from before tool durations: no id, so no label ever
  appendFileSync(f, JSON.stringify({ type: 'tool', at: Date.now(), agentId: 'helper', name: 'Bash', input: { command: 'ls' }, toolUseId: 'toolu_dangle' }) + '\n');
  expect((await post(page, '/api/workspaces/restore', { id })).ok()).toBe(true);
  const done = events(id).filter((e) => e.type === 'tool_done');
  expect(done).toHaveLength(1); // the call whose result never came, marked once; the pre-feature line needs no marker
  expect(done[0]).toMatchObject({ agentId: 'helper', toolUseId: 'toolu_dangle', ms: null });
  await open(page, name);
  await page.locator('#nodes .node').first().press('Enter'); // open the helper's log
  await expect(page.locator('#log .tool')).toHaveCount(2);
  await expect(page.locator('#log .tool[data-tool="toolu_dangle"] .dur')).toHaveText(' · (interrupted)');
  const old = page.locator('#log .tool:not([data-tool])');
  await expect(old).toHaveCount(1);
  await expect(old.locator('.dur')).toHaveCount(0);
});

// A big tool call (Q26 B + Q27 C): the raw one-liner caps at 200 chars with the house unfold link, the click
// grows the pretty JSON tree below the line (no fetch: the input rides in the event), every value node past the
// fold cap starts as one line, opening a node reveals exactly one level, and hide-tool hides the line and the
// block together. A short call under the cap stays today's plain raw line with no link.
test('a big call caps its line and grows the per-node folded tree; hide-tool hides line and block together', async ({ page }) => {
  const name = uniq('tbig');
  const id = await createWs(page, name);
  await open(page, name);
  await showTools(page);
  const paths = ['/worktrees/writer-notes/audits/t-407.md', '/worktrees/writer-notes/audits/t-412.md', '/worktrees/writer-notes/audits/t-419.md'];
  const input = { to: ['arbiter'], text: `${'x'.repeat(210)} tailword`, context_paths: paths, limits: { maxTurns: 30, inner: { deep: 'y'.repeat(100) } } };
  await say(page, id, `tool mcp__jarvis__board_post ${JSON.stringify(input)}`, 'result');
  const raw = JSON.stringify(input);
  const line = page.locator('#log .tool').filter({ hasText: 'board_post' });
  await expect(line).toHaveCount(1);
  await expect(line).toContainText(`→ mcp__jarvis__board_post ${raw.slice(0, 200)}…`); // the capped raw preview
  await expect(line).not.toContainText('tailword'); // the payload stays behind the unfold
  await expect(line.locator('.dur')).toHaveText(/ · \(in progress\)| · \d+\.\d+ s/); // the wall-time label rides the capped line
  await line.locator('.unf').click();
  const block = page.locator('#log .unfold.tool');
  await expect(block).toBeVisible();
  // the root opens its one level; short values stay inline, every value past the fold cap starts as one line
  await expect(block).toContainText('"to": ["arbiter"]');
  await expect(block).toContainText('"text": (219 chars)');
  await expect(block).toContainText('"context_paths": [ ... 3 items ]');
  await expect(block).toContainText('"limits": { ... 2 keys }');
  await expect(block).not.toContainText('tailword'); // nothing is open past the root's level
  const links = block.locator('.unf'); // nth 0 is the root's fold link, then text, context_paths, limits
  await links.nth(1).click(); // open the text node: the whole string, the link flips in place
  await expect(block).toContainText('tailword');
  await expect(links.nth(1)).toHaveText('fold ▴');
  await links.nth(1).click(); // fold it back
  await expect(block).not.toContainText('tailword');
  await links.nth(3).click(); // open the limits: one level only, its own child stays folded
  await expect(block).toContainText('"maxTurns": 30');
  await expect(block).toContainText('"inner": { ... 1 key }');
  await expect(block).not.toContainText('yyyy'); // the deep value sits one click deeper
  await links.nth(3).click(); // fold the limits back
  await expect(block).not.toContainText('"maxTurns": 30');
  await links.nth(1).click(); // leave the text node open for the filter round trip
  await page.locator('#pview').click();
  const toggle = page.locator('#viewMenu label').filter({ hasText: 'Tool calls' }).locator('input');
  await toggle.uncheck(); // hide-tool hides the line and its block together, open state or not
  await expect(line).toBeHidden();
  await expect(block).toBeHidden();
  await toggle.check();
  await expect(line).toBeVisible();
  await expect(block).toBeVisible(); // the open state survives the filter round trip
  await line.locator('.unf').click(); // the line's own link collapses the whole block
  await expect(page.locator('#log .unfold.tool')).toHaveCount(0);
  // a short call under the cap stays today's raw one-liner with no link at all
  await say(page, id, 'bash echo hi', 'result');
  const short = page.locator('#log .tool').filter({ hasText: 'echo hi' });
  await expect(short).toHaveCount(1);
  await expect(short).toContainText('→ Bash {"command":"echo hi","description":"fake"}');
  await expect(short.locator('.unf')).toHaveCount(0);
});
