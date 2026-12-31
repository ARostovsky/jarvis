import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, open, say, uniq, tmp, events } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// The unfold of capped chat lines: a finish line (the routed event carries the header plus its gate/server notes,
// with finish: true) renders the header alone - one line - and grows the fetched report body with the notes below
// it through GET /api/report-text anchored at the line's own log position, a cut
// outgoing line shows the first sentence only and grows its whole local text with no server round trip, the
// fold link is the affordance itself turned around, inline where the unfold link sat, the Reports from agents
// VIEW filter hides the block with its line, and a routed
// event without the flag renders exactly as before (the text inline, no affordance). A page reload proves the
// fetch answer's positions array anchors the same unfold, and a newer text of the sender proves the anchor is
// bounded, never the latest text. A gated finish on a server of its own pins the one-line render and the notes
// inside the unfolded text.

const pad = 'The quick padding line repeats so the tail of the body sits past the old five hundred character preview window of the chat. ';
const body = `## Report\nThe chat preview is gone for good.\n- the trailing trim keeps the grown block tight\n- the route serves the full text\n${pad.repeat(7)}Deep in the body sits tailword, past the preview window.\n\n\n`;
const echoTask = `VERDICT: partial\necho\n${body}`; // echo says the whole task as one text event: a multi-line report body

test('a finish line unfolds the full report through the route and the fold tail collapses it', async ({ page }) => {
  test.setTimeout(60_000);
  const name = uniq('w6unf'), ws = await createWs(page, name);
  // The Reports from agents VIEW filter is off by default: show the arbiter's report lines for this test.
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { report: true } })), [ws]);
  const fetches = { n: 0 };
  await page.route('**/api/report-text*', (route) => { fetches.n++; return route.continue(); });
  await open(page, name);
  expect((await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'rep', task: echoTask })}`)).ok()).toBe(true);
  const rep = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'rep')?.agent.id;
  await expect.poll(() => rep()).toBeTruthy();
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === rep() && e.finish === true)).toBe(true);
  const repLines = page.locator('#log .report').filter({ hasText: `⇐ ${rep()}:` });
  await expect(repLines).toHaveCount(1);
  await expect(repLines).toContainText('unfold full text ▾');
  await expect(repLines).not.toContainText('tailword'); // no preview anywhere: the header and the affordance are the whole line
  await repLines.locator('.unf').click();
  const block = page.locator('#log .unfold.report');
  await expect(block).toHaveCount(1);
  await expect(block).toContainText('tailword'); // the fetched full text, past the old 500-char preview window
  await expect(block.locator('h2')).toHaveText('Report'); // real rendered markdown, not a plain echo
  expect(await block.locator('.ubody').evaluate((b) => (b.textContent ?? '').endsWith('past the preview window.'))).toBe(true); // trailing blank lines trimmed for display
  await expect(block.locator('.ubody')).toHaveCSS('margin-bottom', '0px'); // the block's padding is the only air below the body
  await expect(repLines.locator('.unf')).toHaveText('fold ▴'); // the affordance turned into the fold link, still inline after the capped line
  await expect(block.locator('.unf')).toHaveCount(0); // the block carries no fold tail of its own
  expect(fetches.n).toBe(1); // the unfold went through the route
  // the Reports from agents filter hides the whole line, its affordance and the grown block together
  await page.locator('#pview').click();
  await page.locator('#viewMenu label').filter({ hasText: 'Reports from agents' }).locator('input').uncheck();
  await expect(repLines).toBeHidden();
  await expect(block).toBeHidden();
  await page.locator('#viewMenu label').filter({ hasText: 'Reports from agents' }).locator('input').check();
  await expect(repLines).toBeVisible();
  await expect(block).toBeVisible();
  await repLines.locator('.unf').click(); // the fold link, inline on the line
  await expect(page.locator('#log .unfold.report')).toHaveCount(0);
  await expect(repLines.locator('.unf')).toHaveText('unfold full text ▾');

  // A newer text of the sender after the finish: the positioned fetch must keep naming the report, never the latest text.
  expect((await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: rep(), message: 'say after the finish' })}`)).ok()).toBe(true);
  await expect.poll(() => events(ws).filter((e) => e.type === 'routed' && e.from === rep() && e.finish === true).length).toBe(2);
  await expect(repLines).toHaveCount(2);
  // Reload: the log rebuilds through the agent-log fetch, so the second half proves the positions array path.
  await open(page, name);
  await expect(repLines).toHaveCount(2);
  await repLines.nth(0).locator('.unf').click(); // the older finish: its position anchors the report of its turn
  await expect(page.locator('#log .unfold.report')).toContainText('tailword');
  await expect(page.locator('#log .unfold.report')).not.toContainText('after the finish');
  await repLines.nth(0).locator('.unf').click(); // fold the older one back, through the line's own inline link
  await repLines.nth(1).locator('.unf').click(); // the newer finish: a different position, the newer body
  await expect(page.locator('#log .unfold.report')).toContainText('after the finish');
  await expect(page.locator('#log .unfold.report')).not.toContainText('tailword');
  expect(fetches.n).toBe(3); // one unfold fetch per click, all through the route
});

test('a cut outgoing line unfolds its whole local text, and a routed line without the flag renders as before', async ({ page }) => {
  const name = uniq('w6out'), ws = await createWs(page, name);
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { report: true } })), [ws]);
  const fetches = { n: 0 };
  await page.route('**/api/report-text*', (route) => { fetches.n++; return route.continue(); });
  await open(page, name);
  // cost 12: the $10 budget alert routes the arbiter a non-final message (no finish flag), like every routed
  // event written before the change; echo gives the turn a long report body, so the finish line follows it.
  const task = `cost 12\n${echoTask}`;
  expect((await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'loud', task })}`)).ok()).toBe(true);
  const loud = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'loud')?.agent.id;
  await expect.poll(() => loud()).toBeTruthy();
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === loud() && (e.text as string).includes('over $10'))).toBe(true);
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === loud() && e.finish === true)).toBe(true);
  // The spawn's outgoing line: the first sentence of the flattened text is the whole display cut (a sentence
  // boundary was found before the 300-char cap, so no ellipsis), the rest waits behind the affordance and the
  // whole text stays held locally.
  const outgoing = page.locator('#log .outgoing').filter({ hasText: `⇒ ${loud()}:` });
  await expect(outgoing).toHaveCount(1);
  await expect(outgoing).toContainText('The chat preview is gone for good.');
  await expect(outgoing).not.toContainText('…');
  await expect(outgoing).not.toContainText('trailing trim');
  const aff = outgoing.locator('.unf');
  await aff.scrollIntoViewIfNeeded(); // the click would scroll the log to the link anyway: settle it before the boxes are read
  await aff.click();
  const block = page.locator('#log .unfold.outgoing');
  await expect(block).toContainText('tailword');
  await expect(block.locator('h2')).toHaveText('Report');
  expect(await block.locator('.ubody').evaluate((b) => (b.textContent ?? '').endsWith('past the preview window.'))).toBe(true); // display trim
  expect(fetches.n).toBe(0); // no server round trip: short() is a display cut, the full text was local
  await expect(aff).toHaveText('fold ▴'); // the fold link is the affordance itself
  await expect(block.locator('.unf')).toHaveCount(0); // the block carries no fold tail of its own
  // the fold link rides the capped line itself, never the block bottom: its box sits inside the line's box, above the grown block
  const [affBox, lineBox, blockBox] = await Promise.all([aff.boundingBox(), outgoing.boundingBox(), block.boundingBox()]);
  expect(affBox!.y).toBeGreaterThanOrEqual(lineBox!.y);
  expect(affBox!.y + affBox!.height).toBeLessThanOrEqual(lineBox!.y + lineBox!.height + 1);
  expect(affBox!.y + affBox!.height, 'the fold link sits above the grown block').toBeLessThanOrEqual(blockBox!.y);
  await aff.click(); // the inline fold collapses back to the capped line
  await expect(block).toHaveCount(0);
  await expect(aff).toHaveText('unfold full text ▾');
  const stored = await page.evaluate((id) => (window as any).agents.get('arbiter').log.find((l: any) => l.full)?.full, loud());
  expect(stored.endsWith('\n\n\n')).toBe(true); // the trim is display only: the stored text keeps its tail
  // A routed event without the finish flag renders exactly as before: the text inline, no affordance anywhere.
  const plain = page.locator('#log .report').filter({ hasText: 'over $10' });
  await expect(plain).toHaveCount(1);
  await expect(plain).toContainText('Soft limit');
  await expect(plain.locator('.unf')).toHaveCount(0);
  await expect(plain).not.toContainText('unfold full text');
});

// A gated finish on a server of its own (JARVIS_VERIFY_GATE, the turn-end pattern): the finish line renders its
// header alone - one line, the gate note never a chat line of its own - and the unfold grows the fetched report
// body with the gate note below it.
test.describe('gated finish', () => {
  test.use({ cutStream: true }); // the test stops the server under the open page
test('a gated finish renders one line, the gate note hides behind the unfold, which grows the body with the note', async ({ page }) => {
  test.setTimeout(60_000);
  const port = MAIN_PORT + 1450, url = `http://127.0.0.1:${port}`, data = tmp('w6gate'), repo = tmp('w6gate-repo');
  writeServerConfigs(data);
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf-8', stdio: 'pipe' });
  g('init', '-q');
  writeFileSync(join(repo, 'f.txt'), 'one\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const server: ChildProcess = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(port), XDG_DATA_HOME: data, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_TELEGRAM: '0', JARVIS_VERIFY_GATE: JSON.stringify({ [repo]: 'echo all green' }) }, stdio: 'ignore' });
  try {
    await expect.poll(() => fetch(`${url}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
    const headers = { origin: url };
    const api = (path: string, body: object) => page.request.post(`${url}${path}`, { headers, data: body });
    const ws = (await (await api('/api/workspaces', { name: uniq('w6gate'), project: repo })).json()).id as string;
    await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { report: true } })), [ws]); // the Reports from agents VIEW filter is off by default
    await page.goto(`${url}/`);
    const task = `bash printf 'x\\n' > change.txt && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm change\nsay VERDICT: verified\nsay the report body words`;
    expect((await api('/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'gated', task })}` })).ok()).toBe(true);
    const log = (): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    await expect.poll(() => log().some((e) => e.type === 'routed' && e.finish === true && String(e.text).includes('[server gate passed')), { timeout: 15_000 }).toBe(true);
    const line = page.locator('#log .report').filter({ hasText: 'finished, VERDICT: verified' });
    await expect(line).toHaveCount(1);
    await expect(line).toContainText('unfold full text ▾');
    expect(await line.innerText(), 'one line: the header and the affordance only, the gate note never a line of its own').not.toContain('[server gate passed');
    const aff = line.locator('.unf');
    await aff.scrollIntoViewIfNeeded(); // the click would scroll the log to the link anyway: settle it before the boxes are read
    await aff.click();
    const block = page.locator('#log .unfold.report');
    await expect(block).toContainText('the report body words'); // the fetched report body
    await expect(block).toContainText('[server gate passed: echo all green'); // the gate note rides below the body
    await expect(aff).toHaveText('fold ▴'); // the affordance turned into the fold link, still inline after the header
    await expect(block.locator('.unf')).toHaveCount(0); // the block carries no fold tail of its own
    // the fold link rides the one-line header itself, never the block bottom: its box sits inside the line's box, above the grown block
    const [affBox, lineBox, blockBox] = await Promise.all([aff.boundingBox(), line.boundingBox(), block.boundingBox()]);
    expect(affBox!.y).toBeGreaterThanOrEqual(lineBox!.y);
    expect(affBox!.y + affBox!.height).toBeLessThanOrEqual(lineBox!.y + lineBox!.height + 1);
    expect(affBox!.y + affBox!.height, 'the fold link sits above the grown block').toBeLessThanOrEqual(blockBox!.y);
    await aff.click(); // the inline fold collapses back to the one-line header
    await expect(block).toHaveCount(0);
    await expect(aff).toHaveText('unfold full text ▾');
  } finally {
    if (server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; }
  }
});
});
