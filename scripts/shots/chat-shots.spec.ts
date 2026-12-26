// Screenshots of every state of the chat area: the log's content kinds (code fences, tables, links,
// cost and timestamps, streaming, the earlier-lines fold, the report unfold), the agent card, the VIEW
// menu, the header's context meter, the composer (guard, draft, autosize) and the ask cards and the error toast.
// Not part of `npm run e2e`. Usage: SHOTS_DIR=<folder> E2E_PORT=4750 npm run shots:chat
// Every capture is preceded by DOM assertions of the state it names; the afterAll check fails the run
// unless every png exists and is non-trivially sized.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, open, post, say, uniq, tmp, events, callTool, fakeRunnerSource, jobsWorkspace, jobsBlock, watchRunners, archivePolling, writeConnections, DATA, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4750 npm run shots:chat');
// The whole file shares one server, so its tests run one after another and every test archives its
// workspaces (the shared-server pattern of scripts/shots/metrics-dialog-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
if (dir) mkdirSync(dir, { recursive: true });

const madeWs: string[] = [];
test.afterEach(async ({ page }) => {
  await archivePolling(page);
  for (const ws of madeWs.splice(0)) await post(page, '/api/workspaces/archive', { ws });
});

const shoot = async (page: Page, name: string, loc?: Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page.locator('#log')).screenshot({ path: join(dir!, `${name}.png`) });
};
const wsOf = async (page: Page, extra: object = {}) => {
  const name = uniq('chat');
  const ws = await createWs(page, name, extra);
  madeWs.push(ws);
  return { name, ws };
};
// A second selectable agent written into an archived log, which restore replays: the pattern of the
// addFakeAgent helper, with the task and cwd the agent-card shot needs.
const addAgent = async (page: Page, ws: string, agent: { id: string; task?: string; cwd?: string }) => {
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const { id, ...rest } = agent;
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), JSON.stringify({ type: 'spawned', at: Date.now(), agent: { id, name: id, task: '', cwd: tmp('agent'), status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter', ...rest } }) + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
};
const selectAgent = (page: Page, name: string) => page.locator('#nodes .node', { hasText: name }).press('Enter');
const arbiter = (page: Page) => page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
const repo = () => {
  const r = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', r, ...args], { encoding: 'utf8', stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return r;
};

test('chat-log-code-fence.png and chat-log-table.png: a fenced block with a long line and a pipe table render in the log', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await open(page, name);
  const long = 'const path = "/very/long/path/that/wraps/inside/the/chat/pane/' + 'x'.repeat(220) + '";';
  await say(page, ws, 'say paste this', '```js', 'const x = 1;', long, '```');
  const block = page.locator('#log .codeblock');
  await expect(block).toHaveCount(1); // the fence of the pasted message renders with its Copy button
  const pre = block.locator('pre');
  await expect(pre).toContainText('const x = 1;');
  expect(await pre.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true); // the long line wraps
  const btn = block.locator('button');
  await expect(btn).toHaveText('Copy');
  await expect(btn).toHaveCSS('opacity', '0'); // the button waits for the hover, which is the state shot
  await block.hover();
  await expect(btn).toHaveCSS('opacity', '1');
  await shoot(page, 'chat-log-code-fence');
  await say(page, ws, 'say a table follows', '| id | state |', '|---|---|', '| 1 | done |', '| 2 | running |');
  const table = page.locator('#log table');
  await expect(table).toHaveCount(1);
  await expect(table.locator('th')).toHaveText(['id', 'state']);
  await expect(table.locator('td')).toHaveText(['1', 'done', '2', 'running']);
  await page.mouse.move(1, 1); // parked: the hover was only the code fence's state
  await shoot(page, 'chat-log-table');
});

test('chat-log-earlier-lines.png: a log past 300 lines folds its head into the "earlier lines" row', async ({ page }) => {
  test.setTimeout(180_000);
  const { name, ws } = await wsOf(page);
  await open(page, name);
  // Three turns of 110 said lines each: 330 text lines plus the user and result lines, past the 300-line tail.
  const batch = Array.from({ length: 110 }, (_, i) => `say filler line ${i}`).join('\n');
  for (let i = 0; i < 3; i++) await say(page, ws, batch);
  await expect.poll(() => events(ws).filter((e) => e.type === 'result').length, { timeout: 90_000 }).toBe(3);
  await open(page, name); // the fold is drawn by the replay, not by the live appends
  const more = page.locator('#log .more');
  await expect(more).toBeVisible();
  const text = (await more.textContent()) ?? '';
  expect(text).toMatch(/^▲ \d+ earlier lines$/);
  expect(Number(/(\d+)/.exec(text)![1])).toBeGreaterThanOrEqual(20);
  await page.evaluate(() => { document.getElementById('log')!.scrollTop = 0; }); // the row sits above the tail
  await expect(more).toBeVisible();
  await shoot(page, 'chat-log-earlier-lines');
});

test('chat-log-cost-timestamps.png: the result line carries its cost span and View > Timestamps adds the time', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await open(page, name);
  await say(page, ws, 'cost 1.234', 'say priced work');
  const line = page.locator('#log .result').last();
  await expect(line).toContainText('■ done');
  await expect(line.locator('.cost')).toHaveText(' · $1.234'); // the span the cost filter hides
  await arbiter(page);
  await page.locator('#pview').click();
  const ts = page.locator('#viewMenu label').filter({ hasText: 'Timestamps' }).locator('input');
  await ts.check();
  await expect.poll(() => line.evaluate((el) => getComputedStyle(el, '::before').content)).toMatch(/^"\d\d:\d\d"$/);
  await page.mouse.move(1, 1);
  await page.mouse.down(); // a pointerdown outside closes the menu without closing the panel
  await expect(page.locator('#viewMenu')).not.toHaveClass(/open/);
  await shoot(page, 'chat-log-cost-timestamps');
});

test('chat-log-streaming.png: a paced reply shows its growing live line mid-stream', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await open(page, name);
  await say(page, ws, 'pace 400', 'say Streaming a reply that types itself out word by word');
  const live = page.locator('#log .live');
  await expect(live).toBeVisible({ timeout: 15_000 });
  await expect(live).toContainText(/^Streaming/); // the prefix only: the tail keeps growing
  await expect(page.locator('#core')).toHaveClass(/\brunning\b/);
  await shoot(page, 'chat-log-streaming');
  await expect(live).toHaveCount(0, { timeout: 20_000 }); // the final text replaces the stream
  await expect(page.locator('#log div:not(.user)').filter({ hasText: /types itself out/ })).toHaveCount(1);
});

test('chat-log-links.png: a bare URL, a file path and an agent id all render as links', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('chat');
  const ws = await createWs(page, name, { project: repo() });
  madeWs.push(ws);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say helper done"}');
  await expect.poll(() => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent?.id, { timeout: 15_000 }).toBeTruthy();
  const id = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper')!.agent.id as string;
  await expect(page.locator('#log .outgoing a.agent-link').filter({ hasText: id })).toBeVisible(); // the "=> id:" task line
  const links = tmp('links'), md = join(links, 'report.md');
  writeFileSync(md, 'the report body');
  await say(page, ws, `say see https://shots.example.test/run/17 and the report at ${md}`);
  await expect(page.locator('#log a[href="https://shots.example.test/run/17"]').last()).toBeVisible();
  await expect(page.locator(`#log a[href="/api/local-file?path=${encodeURIComponent(md)}"]`).last()).toBeVisible();
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === id && e.to === 'arbiter'), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('idle');
  await expect(page.locator('#log .tool .dur').last()).toHaveText(/^ · [\d.]+ s$/); // the wall-time label of the tool call, its own muted span
  await shoot(page, 'chat-log-links');
});

test('chat-report-unfold.png: a folded and an unfolded report line and an unfolded outgoing line', async ({ page }) => {
  test.setTimeout(120_000);
  const name = uniq('chat');
  const ws = await createWs(page, name);
  madeWs.push(ws);
  // The chat panel at 600 px (the default is 440) so the three states fit one picture, and the report
  // lines shown: the Reports from agents VIEW filter is off by default.
  await page.addInitScript(([id]) => {
    localStorage.setItem(`jarvis.panel.${id}`, JSON.stringify({ w: 600, x: 16, t: 56, b: 16 }));
    localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { report: true } }));
  }, [ws]);
  await open(page, name);
  // The task is also the report body: the fake's echo says the whole message as one text block, so the
  // finish line names a many-line report and the spawn's outgoing line carries the same text, cut at 300.
  const pad = 'The quick padding line repeats so the tail of the body sits past the old five hundred character preview window of the chat. ';
  const task = `VERDICT: partial\necho\n## Report\nThe chat preview is gone for good; the unfold serves the whole body.\n- the grown block keeps its inner scrollbar\n- the fold tail collapses it back\n${pad.repeat(7)}Deep in the body sits tailword, past the preview window.\n\n\n`;
  const spawn = (agent: string) => say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: agent, task })}`);
  expect((await spawn('rep1')).ok()).toBe(true);
  const rep1 = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'rep1')?.agent.id;
  await expect.poll(() => rep1()).toBeTruthy();
  const outgoing = page.locator('#log .outgoing').filter({ hasText: `⇒ ${rep1()}:` });
  await expect(outgoing).toContainText('…'); // the 300-char display cut of the spawn's task line
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === rep1() && e.finish === true), { timeout: 15_000 }).toBe(true);
  expect((await spawn('rep2')).ok()).toBe(true);
  const rep2 = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'rep2')?.agent.id;
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === rep2() && e.finish === true), { timeout: 15_000 }).toBe(true);
  const reportLine = (agent: () => string | undefined) => page.locator('#log .report').filter({ hasText: `⇐ ${agent()}:` });
  await expect(reportLine(rep1)).toHaveCount(1);
  await expect(reportLine(rep2)).toHaveCount(1);
  // the folded report line: the header and the affordance are its whole visible content, nothing of the body
  await expect(reportLine(rep2)).toContainText('unfold full text ▾');
  await expect(reportLine(rep2)).not.toContainText('tailword');
  // the unfolded incoming report: the full text grown below the line as a bordered block of rendered markdown
  await reportLine(rep1).locator('.unf').click();
  const block = page.locator('#log .unfold.report');
  await expect(block).toContainText('tailword');
  await expect(block.locator('h2')).toHaveText('Report');
  await expect(reportLine(rep1).locator('.unf')).toHaveText('fold ▴'); // the affordance turned into the inline fold link, its place unchanged
  // the unfolded outgoing line: the same growth from the line's own local text
  await outgoing.locator('.unf').click();
  const outBlock = page.locator('#log .unfold.outgoing');
  await expect(outBlock).toContainText('tailword');
  await expect(outBlock.locator('h2')).toHaveText('Report');
  await shoot(page, 'chat-report-unfold');
});

test('chat-log-board-intercom.png: a board note and mail from another workspace show their line formats', async ({ page }) => {
  test.setTimeout(120_000);
  const a = await wsOf(page), b = await wsOf(page);
  await open(page, a.name);
  await callTool(page, a.ws, 'board_post', { to: ['arbiter'], text: 'decision: the chat area shots live in scripts/shots' });
  await expect(page.locator('#log .note').filter({ hasText: /✎ board #\d+ → jarvis: decision/ })).toBeVisible();
  await callTool(page, b.ws, 'tell_workspace', { to: [a.name], text: 'the intercom message from the second workspace' });
  await expect(page.locator('#log .note').filter({ hasText: `✉ from ${b.name}: the intercom message` })).toBeVisible();
  await expect.poll(() => events(a.ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('idle'); // the wake settles
  await shoot(page, 'chat-log-board-intercom');
});

test('chat-agent-card.png: the open Task and Working folder rows of an agent with both, the rest collapsed', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  const task = 'Write the chat area shot spec', cwd = tmp('cardcwd');
  await addAgent(page, ws, { id: 'tasky', task, cwd });
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [ws]); // the card rows are the shot's subject, hidden by the off-by-default Agent run details toggle
  await open(page, name);
  await selectAgent(page, 'tasky');
  const card = { task: page.locator('#taskrow'), cwd: page.locator('#cwdrow'), sep: page.locator('#cardsep') };
  await expect(page.locator('#stepprompt')).toBeHidden(); // the seeded agent has no step prompt: no prompt row
  for (const row of [card.task, card.cwd]) {
    await expect(row).toBeVisible();
    await expect(row).not.toHaveAttribute('open', ''); // every card row starts collapsed
  }
  await expect(card.sep).toBeVisible(); // the house rule closes the card off the log
  await card.task.locator('summary').click(); // the Task row opens: the state the shot pins
  await expect(card.task).toHaveAttribute('open');
  await expect(card.task.locator('pre')).toHaveText(task); // the task text alone, no cwd line
  await card.cwd.locator('summary').click(); // the Working folder row opens with the plain path
  await expect(card.cwd).toHaveAttribute('open');
  await expect(card.cwd.locator('pre')).toHaveText(cwd);
  // The card alone is a few text lines: clip it together with the log start under it.
  await page.mouse.move(1, 1); // parked: the summary stays as it was clicked, without its hover
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  const bb = (await card.cwd.boundingBox())!;
  await page.screenshot({ path: join(dir!, 'chat-agent-card.png'), clip: { x: Math.max(0, bb.x - 8), y: Math.max(0, bb.y - 56), width: bb.width + 16, height: Math.min(420, bb.height + 300) } });
});

test('chat-view-menu.png: the arbiter VIEW menu, its grouped rows and the Panels group', async ({ page }) => {
  test.setTimeout(120_000);
  const p = await jobsWorkspace(page);
  p.set('r1', { state: 'running', step: 'train' });
  await watchRunners(page, p.ws, p.name, ['r1']);
  await expect(jobsBlock(page)).toBeVisible();
  // one pipeline puts the Pipeline notices row on; its autoscale every is an hour, so no tick runs here
  const spec = join(tmp('pipe'), 'chatview.yaml');
  writeFileSync(spec, 'pipeline: chatview\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}\nstart: a\nsteps:\n  a:\n    agent: {name: wa, role: coder}\n    workdir: none\n    prompt: say step a {{item.id}}\n    on: {verified: done, failed: escalate}\n');
  await callTool(page, p.ws, 'pipeline_start', { spec });
  await expect.poll(async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === p.ws)?.pipelines).toBeGreaterThan(0);
  await page.waitForTimeout(2100); // one workspaces poll: the page learns the count before the menu renders
  await arbiter(page);
  await page.locator('#pview').click();
  const menu = page.locator('#viewMenu');
  await expect(menu).toHaveClass(/open/);
  await expect(menu.getByText('Jarvis (agents inherit this)')).toBeVisible();
  // the whole reading order: the groups with their alphabetical rows, the dividers, the panels, the default action
  expect(await menu.evaluate((m) => [...m.children].map((c) => (c.tagName === 'HR' ? '|' : (c.textContent ?? '').trim())))).toEqual([
    'Jarvis (agents inherit this)', 'Agent lines', 'Board notes', 'Messages to agents', 'Pipeline notices', 'Reports from agents', 'Tool calls', '|',
    'Chat details', 'Agent run details', 'Costs', 'Timestamps', '|', 'Panels', 'Jobs', 'Metrics', 'chatview', 'USE AS DEFAULT FOR ALL WORKSPACES',
  ]); // no Inputs row: the user's own messages are never hidden
  await expect(menu.locator('label').filter({ hasText: 'Pipeline notices' }).locator('input')).not.toBeChecked(); // off by default
  await shoot(page, 'chat-view-menu', menu);
  await page.mouse.move(1, 1);
  await page.mouse.down(); // outside: the menu closes, the panel stays
  await expect(menu).not.toHaveClass(/open/);
  await callTool(page, p.ws, 'pipeline_stop', { pid: 'chatview' }); // leave nothing half-run for the next spec on this server
});

test('chat-view-menu-agent.png: the VIEW menu of a sub-agent marks every setting inherited', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await addAgent(page, ws, { id: 'subview' });
  await open(page, name);
  await selectAgent(page, 'subview');
  await page.locator('#pview').click();
  const menu = page.locator('#viewMenu');
  await expect(menu).toHaveClass(/open/);
  await expect(menu.getByText('subview', { exact: true })).toBeVisible(); // the head names the agent
  expect(await menu.evaluate((m) => [...m.children].map((c) => (c.tagName === 'HR' ? '|' : (c.textContent ?? '').replace('inherited', '').trim())))).toEqual([
    'subview', 'Agent lines', 'Board notes', 'Messages to agents', 'Reports from agents', 'Tool calls', '|',
    'Chat details', 'Agent run details', 'Costs', 'Timestamps', '|',
  ]); // the same groups, no Pipeline notices row: the workspace has no pipeline
  await expect(menu.locator('small').filter({ hasText: 'inherited' })).toHaveCount(7); // every row: the agent has no setting of its own
  await expect(menu.getByText('Panels', { exact: true })).toHaveCount(0); // panels are the arbiter's
  await expect(menu.getByRole('button', { name: 'USE AS DEFAULT FOR ALL WORKSPACES' })).toHaveCount(0);
  await shoot(page, 'chat-view-menu-agent', menu);
  await page.mouse.move(1, 1);
  await page.mouse.down();
  await expect(menu).not.toHaveClass(/open/);
});

test('chat-pmeta-full.png: the header context meter past the soft bound of the configured window', async ({ page }) => {
  test.setTimeout(120_000);
  // The login entry gives the model a 70k window with a 40% soft bound (28k) and a 75% hard bound (52.5k,
  // clamped to 60% of the session window = 42k): one turn's 30k sits between them, the amber full state.
  writeConnections([], { login: { models: [{ id: 'sonnet', contextWindow: 70_000, reset: { softPercent: 40, hardPercent: 75 } }] } });
  try {
    const name = uniq('chat');
    const ws = await createWs(page, name, { project: repo() });
    madeWs.push(ws);
    await open(page, name);
    // The fake adds 30k tokens per turn: one task turn fills 30k of the 70k window.
    await say(page, ws, 'tool mcp__jarvis__spawn_agent ' + JSON.stringify({ name: 'bigctx', task: 'window 70000\nsay starting\nsay all done' }));
    await expect.poll(() => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'bigctx')?.agent?.id, { timeout: 15_000 }).toBeTruthy();
    const id = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'bigctx')!.agent.id as string;
    await expect.poll(() => events(ws).filter((e) => e.type === 'context' && e.agentId === id).at(-1)?.tokens, { timeout: 30_000 }).toBe(30_000);
    await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === id).at(-1)?.status).toBe('idle');
    await selectAgent(page, 'bigctx');
    const pmeta = page.locator('#pmeta');
    await expect(pmeta).toHaveClass(/\bfull\b/);
    await expect(pmeta).not.toHaveClass(/\bover\b/);
    await expect(pmeta).toContainText('ctx 30k/42k/70k (43%)');
    // One row at the 440px drag floor (the default steps with the viewport): the metadata is one whole line (the figure included) that
    // ellipsizes when the room runs out, its box stays clear of the buttons, the row never wraps.
    await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, w: 440 })); // the app's own geometry path (testhooks)
    const geo = await page.evaluate(() => {
      const px = (e: Element) => e.getBoundingClientRect();
      const head = document.querySelector('#panel header')!;
      const h2 = document.querySelector('#ptitle') as HTMLElement;
      const meta = document.querySelector('#pmeta') as HTMLElement;
      const view = document.querySelector('#pview')!;
      const close = document.querySelector('#pclose')!;
      const headCy = px(head).top + head.clientHeight / 2;
      const inRow = (e: Element) => Math.abs(px(e).top + px(e).height / 2 - headCy) < 2; // a wrap would sit a row apart
      return {
        panelW: Math.round(px(document.querySelector('#panel')!).width),
        oneRow: [h2, meta, view, close].every(inRow),
        ellipsis: getComputedStyle(meta).textOverflow,
        metaClipped: meta.scrollWidth > meta.clientWidth, // the line does not fit whole at 440px
        nameClipped: h2.scrollWidth > h2.clientWidth,
        metaBeforeButtons: px(meta).right <= px(view).left + 1, // nothing is hard-clipped under the buttons
        text: meta.textContent,
      };
    });
    expect(geo.panelW).toBe(440);
    expect(geo.oneRow).toBe(true);
    expect(geo.ellipsis).toBe('ellipsis');
    expect(geo.metaClipped).toBe(true);
    expect(geo.nameClipped).toBe(false); // the metadata gives way first, the name stays whole
    expect(geo.metaBeforeButtons).toBe(true);
    expect(geo.text).toContain('ctx 30k/42k/70k (43%)');
    await shoot(page, 'chat-pmeta-full', page.locator('#panel header'));
  } finally { writeConnections([]); } // leave nothing for the specs after this one on the same server
});

test('chat-composer-locked.png, chat-composer-unlocked.png, chat-composer-draft.png and chat-composer-autosize.png: the guarded input, the double-click unlock, the draft across a switch and the growing textarea', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await addAgent(page, ws, { id: 'sub1' });
  await open(page, name);
  await selectAgent(page, 'sub1');
  const input = page.locator('#dinput');
  await expect(input).toHaveJSProperty('readOnly', true);
  await expect(input).toHaveAttribute('placeholder', 'Works for Jarvis · double-click to write anyway');
  await shoot(page, 'chat-composer-locked', page.locator('#direct'));
  await input.dblclick();
  await expect(input).toHaveJSProperty('readOnly', false);
  await expect(input).toHaveAttribute('placeholder', 'Message the agent directly…  (Enter to send, Shift+Enter for new line)');
  await shoot(page, 'chat-composer-unlocked', page.locator('#direct'));
  await input.fill(''); // nothing was sent: unlocking alone writes nothing

  // The draft survives switching agents: select() saves the box under the old agent's key.
  await arbiter(page);
  await input.fill('draft that survives a switch');
  await selectAgent(page, 'sub1');
  await expect(input).toHaveValue(''); // the sub-agent holds no draft
  await arbiter(page);
  await expect(input).toHaveValue('draft that survives a switch');
  await shoot(page, 'chat-composer-draft', page.locator('#direct'));
  await input.fill('');

  const h0 = (await input.boundingBox())!.height;
  await input.fill(Array.from({ length: 10 }, (_, i) => `line ${i + 1} of the pasted draft`).join('\n'));
  const h1 = (await input.boundingBox())!.height;
  expect(h1).toBeGreaterThan(h0 + 60); // the textarea grows with its content
  await shoot(page, 'chat-composer-autosize', page.locator('#direct'));
  await input.fill('');
});

test('chat-ask-permission.png: the ALLOW/DENY pane of a tool the agent wants', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await open(page, name);
  await say(page, ws, 'perm Bash {"command":"rm -rf build"}');
  const pane = page.locator('#askPanes .ask-pane:not([hidden])'); // the first live ask opens the dialog
  await expect(pane).toContainText('arbiter wants Bash');
  await expect(pane.locator('pre')).toContainText('"command": "rm -rf build"');
  await expect(page.locator('#core')).toHaveClass(/\bwaiting\b/);
  await shoot(page, 'chat-ask-permission', page.locator('#askDlg'));
  await pane.getByRole('button', { name: 'DENY' }).click();
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});

test('chat-ask-question.png: the question pane with described options, a preview, the Other input and the notes', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await open(page, name);
  const questions = [{ question: 'Which layout?', header: 'Layout', multiSelect: false, options: [
    { label: 'Sidebar', description: 'agents listed on the left', preview: '┌ sidebar ─────┐\n│ agents        │\n└───────────────┘' },
    { label: 'Tabs', description: 'one tab per agent' },
  ] }];
  await say(page, ws, 'perm AskUserQuestion ' + JSON.stringify({ questions }));
  const pane = page.locator('#askPanes .ask-pane:not([hidden])');
  await expect(pane).toContainText('arbiter asks');
  await expect(pane).toContainText('Which layout?');
  await expect(pane.getByRole('button', { name: /^Tabs/ })).toContainText('one tab per agent');
  const answer = pane.getByRole('button', { name: 'ANSWER' });
  await expect(answer).toBeDisabled();
  await pane.getByRole('button', { name: /^Sidebar/ }).click();
  await expect(pane.locator('.ask-prev')).toBeVisible(); // the picked option's preview unfolds
  await expect(answer).toBeEnabled();
  await expect(pane.getByPlaceholder('Other…')).toBeVisible();
  await expect(pane.getByPlaceholder('Notes for the agent (optional)…')).toBeVisible();
  await shoot(page, 'chat-ask-question', page.locator('#askDlg'));
  await pane.getByRole('button', { name: 'SKIP' }).click();
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
});

test('chat-ask-stacked.png: a runner approval card and two asks wait together, the rail holds the stack', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page, { notes: tmp('notes') });
  const draft = fakeRunnerSource({}, tmp('drafts'));
  await open(page, name);
  await callTool(page, ws, 'propose_runner_source', { name: draft.name, dir: draft.dir, report: 'ok' });
  const runnerCard = page.locator(`#asks [data-runner-source="${draft.name}"]`); // the runner card keeps the #asks flow
  await expect(runnerCard).toBeVisible();
  // one session holds one pending ask, so the second ask comes from a spawned agent whose task is its perm script
  await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'asker', task: 'perm Write {"file_path":"/tmp/a","content":"b"}' })}`);
  await expect(page.locator('#askRail .ask-tab')).toHaveCount(1); // the first live ask opened the dialog
  await say(page, ws, 'perm Bash {"command":"ls -la"}');
  const tabs = page.locator('#askRail .ask-tab');
  await expect(tabs).toHaveCount(2); // the stack: one tab per ask
  await expect(page.locator('#askPanes .ask-pane:not([hidden])')).toHaveCount(1); // exactly one pane visible
  await shoot(page, 'chat-ask-stacked', page.locator('#askDlg')); // the rail with its two tabs and the visible pane
  const denyPane = () => page.locator('#askPanes .ask-pane:not([hidden])').getByRole('button', { name: 'DENY' });
  await denyPane().click();
  await expect(tabs).toHaveCount(1);
  await denyPane().click();
  await expect(page.locator('#askPanes .ask-pane')).toHaveCount(0);
  await runnerCard.getByRole('button', { name: 'Reject' }).click();
  await expect(runnerCard).toHaveCount(0);
});

test('chat-toast.png: a refused send shows the error toast with its close cross', async ({ page }) => {
  test.setTimeout(120_000);
  const { name, ws } = await wsOf(page);
  await open(page, name);
  await arbiter(page);
  await page.route('**/api/send', (r) => r.fulfill({ status: 400, body: 'agent refused: ' + 'x'.repeat(120) }));
  await page.fill('#dinput', 'say kept');
  await page.locator('#dinput').press('Enter');
  const toast = page.locator('#toast');
  await expect(toast).toContainText('send failed: agent refused: xxx');
  await expect(page.locator('#toastClose')).toBeVisible();
  await shoot(page, 'chat-toast', toast);
  await page.locator('#toastClose').click();
  await expect(toast).toBeHidden();
  await expect(page.locator('#dinput')).toHaveValue('say kept'); // the refused text stays in the box
  await page.unroute('**/api/send');
});

// The self-check: every state png exists and is non-trivially sized; the mapping lands in manifest.json
// (merged with the one of the voice spec when both run into the same folder).
const SHOTS = [
  'chat-log-code-fence', 'chat-log-table', 'chat-log-earlier-lines', 'chat-log-cost-timestamps', 'chat-log-streaming', 'chat-log-links', 'chat-log-board-intercom',
  'chat-report-unfold',
  'chat-agent-card', 'chat-view-menu', 'chat-view-menu-agent', 'chat-pmeta-full',
  'chat-composer-locked', 'chat-composer-unlocked', 'chat-composer-draft', 'chat-composer-autosize',
  'chat-ask-permission', 'chat-ask-question', 'chat-ask-stacked', 'chat-toast',
];
test.afterAll(() => {
  if (!dir) return;
  const mf = join(dir, 'manifest.json');
  const map: Record<string, string> = existsSync(mf) ? JSON.parse(readFileSync(mf, 'utf8')) : {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(mf, `${JSON.stringify(map, null, 2)}\n`);
});
