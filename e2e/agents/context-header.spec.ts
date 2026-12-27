import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, open, uniq, say, post, events, writeConnections, DATA, tmp, type Page } from '../helpers.ts';

// The header's context figure (ctx current/cap/window (pct%)): the window is the model entry's contextWindow
// (the login record here), not what the session reported (wrong for some gateways), the cap is the reset's
// hard bound and the soft bound colours the line. The fake session reports a 200k window throughout.

const pmeta = (page: Page) => page.locator('#pmeta');
const arbCtx = (ws: string) => events(ws).filter((e) => e.type === 'context' && e.agentId === 'arbiter').at(-1);

test('ctx figure: the entry window overrides the session max, the cap is the hard bound, amber over the soft bound', async ({ page }) => {
  // haiku and opus ride along: the catalog must keep serving the models parallel specs spawn under the login
  writeConnections([], { login: { models: [{ id: 'haiku' }, { id: 'sonnet', contextWindow: 100_000, reset: { softPercent: 20, hardPercent: 90 } }, { id: 'opus' }] } });
  try {
    const name = uniq('ctxwin');
    const ws = await createWs(page, name);
    await open(page, name);
    await say(page, ws, 'say warm');
    await expect.poll(() => arbCtx(ws)?.tokens).toBe(30_000);
    expect(arbCtx(ws)).toMatchObject({ tokens: 30_000, max: 200_000, window: 100_000, soft: 20_000, cap: 90_000 });
    await expect(pmeta(page)).toContainText('ctx 30k/90k/100k (30%)'); // 30k of the entry's 100k window, not of the 200k the session reports
    await expect(pmeta(page)).toHaveClass(/\bfull\b/); // over the soft bound of 20k
    await expect(pmeta(page)).not.toHaveClass(/\bover\b/);
  } finally { writeConnections([]); } // leave nothing for the specs after this one on the same server
});

test('ctx figure: red over the hard cap, the percent of the window', async ({ page }) => {
  // haiku and opus ride along: the catalog must keep serving the models parallel specs spawn under the login
  writeConnections([], { login: { models: [{ id: 'haiku' }, { id: 'sonnet', contextWindow: 100_000, reset: { softPercent: 20, hardPercent: 50 } }, { id: 'opus' }] } });
  try {
    const name = uniq('ctxcap');
    const ws = await createWs(page, name);
    await open(page, name);
    await say(page, ws, 'say warm\nlater 300 say more'); // the task turn plus the queued one: 60k
    await expect.poll(() => arbCtx(ws)?.tokens).toBe(60_000);
    expect(arbCtx(ws)).toMatchObject({ window: 100_000, soft: 20_000, cap: 50_000 });
    await expect(pmeta(page)).toContainText('ctx 60k/50k/100k (60%)');
    await expect(pmeta(page)).toHaveClass(/\bover\b/); // 60k is over the cap of 50k
  } finally { writeConnections([]); }
});

test('ctx figure: muted below the soft bound, the defaults without an entry', async ({ page }) => {
  const name = uniq('ctxplain');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'say warm');
  await expect.poll(() => arbCtx(ws)?.tokens).toBe(30_000);
  expect(arbCtx(ws)).toMatchObject({ tokens: 30_000, max: 200_000, window: 200_000, soft: 100_000, cap: 120_000 }); // soft 50%, the cap clamped to 60% of the window
  await expect(pmeta(page)).toContainText('ctx 30k/120k/200k (15%)');
  await expect(pmeta(page)).not.toHaveClass(/\bfull\b/);
  await expect(pmeta(page)).not.toHaveClass(/\bover\b/);
});

// Mid-turn: every top-level assistant message emits a live-only context event with its usage, never written
// to events.jsonl, so the turn-end measurement from getContextUsage stays the persisted source of truth.
test('the figure moves mid-turn, live only; a reload replays the turn-end measurement only', async ({ page }) => {
  const name = uniq('ctxlive');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"ctxhelp","task":"say hi"}');
  const node = page.locator('#nodes .node', { hasText: 'ctxhelp' });
  await expect(node.locator('.sub')).toHaveText(/^idle · .* · 15%$/); // 30k of the 200k window
  const agentId = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'ctxhelp').agent.id;
  await node.press('Enter');
  await expect(page.locator('#ptitle')).toHaveText('CTXHELP');
  await expect(pmeta(page)).toContainText('ctx 30k/120k/200k (15%)');
  // The assistant message reports 90k mid-turn: the header shows it while the turn is still running.
  expect((await post(page, '/api/send', { ws, id: agentId, text: 'usage 90000\nsay thinking\nsleep 2500\nsay done' })).ok()).toBe(true);
  await expect(pmeta(page)).toContainText('ctx 90k/120k/200k (45%)');
  await expect(node.locator('.sub')).toHaveText(/^running · .* · 45%$/);
  expect(events(ws).some((e) => e.type === 'context' && e.tokens === 90_000)).toBe(false); // live only: never persisted
  // The turn ends with the real measurement: the first turn's 30k plus this one's.
  await expect(node.locator('.sub')).toHaveText(/^idle · .* · 30%$/);
  expect(events(ws).filter((e) => e.type === 'context' && e.agentId === agentId).map((e) => e.tokens)).toEqual([30_000, 60_000]);
  // A reload replays the persisted events only: the mid-turn figure is gone, the turn-end one stays.
  await open(page, name);
  await node.press('Enter');
  await expect(pmeta(page)).toContainText('ctx 60k/120k/200k (30%)');
});

// Before the first turn result there is no measurement yet, but the turn's assistant messages already carry
// their usage: the header shows an interim figure from the first one with usage on, the model entry's window
// standing in for the still unknown session max. The turn result replaces it with the real measurement, the
// only one a reload ever replays.
test('the figure shows during the first turn: the entry window stands in, the result replaces it', async ({ page }) => {
  // haiku and opus ride along: the catalog must keep serving the models parallel specs spawn under the login
  writeConnections([], { login: { models: [{ id: 'haiku' }, { id: 'sonnet', contextWindow: 100_000, reset: { softPercent: 20, hardPercent: 90 } }, { id: 'opus' }] } });
  try {
    const name = uniq('ctxinterim');
    const ws = await createWs(page, name);
    await open(page, name);
    await say(page, ws, 'say first\nusage 40000\nsay thinking\nsleep 2500\nsay done'); // 0k then 40k mid-turn, the turn held by the sleep
    await expect(pmeta(page)).toContainText('ctx 40k/90k/100k (40%)'); // the entry window, not a session max: none is known yet
    expect(events(ws).some((e) => e.type === 'context' && e.agentId === 'arbiter'), 'interim is live only: nothing persisted before the result').toBe(false);
    await expect.poll(() => arbCtx(ws)?.tokens).toBe(30_000); // the turn result is the first persisted measurement
    expect(arbCtx(ws)).toMatchObject({ tokens: 30_000, max: 200_000, window: 100_000, soft: 20_000, cap: 90_000 });
    await expect(pmeta(page)).toContainText('ctx 30k/90k/100k (30%)');
  } finally { writeConnections([]); } // leave nothing for the specs after this one on the same server
});

// The header slots are fixed: [VIEW][COMPACT or STOP][RESET or DELETE][X]. A slot whose button does not
// apply holds an invisible ghost of its width, so the X never shifts x in any state.
test('the button slots hold their x position in every state', async ({ page }) => {
  const name = uniq('ctxslots');
  const ws = await createWs(page, name);
  await open(page, name);
  // Fresh workspace, the arbiter has no session yet: both slots are ghosts.
  await expect(page.locator('#pcompact')).toHaveCSS('visibility', 'hidden');
  await expect(page.locator('#pdelete')).toHaveCSS('visibility', 'hidden');
  const xOf = async (sel: string) => (await page.locator(sel).boundingBox())!.x;
  const x0 = { view: await xOf('#pview'), close: await xOf('#pclose') };
  // Arbiter idle with a session: VIEW COMPACT RESET X.
  await say(page, ws, 'say warm');
  await expect.poll(() => arbCtx(ws)?.tokens).toBe(30_000);
  await expect(page.locator('#pcompact')).toBeVisible();
  await expect(page.locator('#preset')).toBeVisible();
  const x1 = { view: await xOf('#pview'), close: await xOf('#pclose') };
  expect(x1).toEqual(x0);
  // Arbiter running: VIEW STOP X, the DELETE slot a ghost.
  await say(page, ws, 'sleep 2500');
  await expect(page.locator('#pstop')).toBeVisible();
  await expect(page.locator('#pcompact')).toBeHidden();
  await expect(page.locator('#preset')).toBeHidden();
  await expect(page.locator('#pdelete')).toHaveCSS('visibility', 'hidden');
  const x2 = { view: await xOf('#pview'), close: await xOf('#pclose') };
  expect(x2).toEqual(x0);
  // A sub-agent: VIEW COMPACT DELETE X, the RESET slot a ghost.
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"slotshelp","task":"say hi"}');
  const node = page.locator('#nodes .node', { hasText: 'slotshelp' });
  await expect(node.locator('.sub')).toHaveText(/^idle/);
  await node.press('Enter');
  await expect(page.locator('#ptitle')).toHaveText('SLOTSHELP');
  await expect(page.locator('#pcompact')).toBeVisible();
  await expect(page.locator('#pdelete')).toBeVisible();
  await expect(page.locator('#preset')).toBeHidden(); // RESET does not apply to a sub-agent at all
  const x3 = { view: await xOf('#pview'), close: await xOf('#pclose') };
  expect(x3).toEqual(x0);
});

// The header is one row at the 440px drag floor (PANEL_MIN_W in panelgeom.js; the default steps with the viewport): the metadata
// is one whole flexible line (the figure included) that gives up its room first, ellipsized and then gone to
// nothing; the name ellipsizes only after the metadata is already at zero; the buttons never move.
test('one row at the 440px panel: the metadata gives way before the name, the buttons keep their slots', async ({ page }) => {
  const name = uniq('ctxrow');
  const ws = await createWs(page, name);
  await open(page, name);
  await page.evaluate(() => (window as any).setPanel({ ...(window as any).panelBox, w: 440 })); // the app's own geometry path (testhooks): the narrow floor
  await say(page, ws, 'say warm');
  await expect.poll(() => arbCtx(ws)?.tokens).toBe(30_000);
  const geo = () => page.evaluate(() => {
    const px = (e: Element) => e.getBoundingClientRect();
    const panel = document.querySelector('#panel')!;
    const head = document.querySelector('#panel header')!;
    const h2 = document.querySelector('#ptitle') as HTMLElement;
    const meta = document.querySelector('#pmeta') as HTMLElement;
    const view = document.querySelector('#pview')!;
    const close = document.querySelector('#pclose')!;
    const headCy = px(head).top + head.clientHeight / 2;
    const inRow = (e: Element) => Math.abs(px(e).top + px(e).height / 2 - headCy) < 2; // a wrap would sit a row apart
    return {
      panelW: Math.round(px(panel).width),
      oneRow: [h2, meta, view, close].every(inRow),
      metaW: meta.clientWidth,
      metaClipped: meta.scrollWidth > meta.clientWidth,
      metaBeforeButtons: px(meta).right <= px(view).left + 1,
      nameClipped: h2.scrollWidth > h2.clientWidth,
      nameText: h2.textContent,
    };
  });
  // The short arbiter name plus the full metadata line at the 440px floor: the metadata alone absorbs the deficit.
  const arb = await geo();
  expect(arb.panelW).toBe(440);
  expect(arb.oneRow).toBe(true);
  expect(arb.metaW).toBeGreaterThan(0);
  expect(arb.metaClipped).toBe(true); // the line ellipsizes as a whole, the figure with it
  expect(arb.nameClipped).toBe(false); // the name stays complete while the metadata still has room to give
  expect(arb.metaBeforeButtons).toBe(true);
  // A very long name with the max button set (VIEW COMPACT DELETE X): only now, with the metadata fully
  // gone, does the name start ellipsizing; the row stays one line and the buttons stay in place.
  await say(page, ws, 'tool mcp__jarvis__spawn_agent ' + JSON.stringify({ name: 'rowhelp-with-a-name-far-longer-than-the-panel-is-wide', task: 'say hi' }));
  const node = page.locator('#nodes .node', { hasText: 'rowhelp' });
  await expect(node.locator('.sub')).toHaveText(/^idle · .* · 15%$/); // the sub's turn measured its context
  await node.press('Enter');
  await expect(page.locator('#ptitle')).toContainText('ROWHELP');
  const sub = await geo();
  expect(sub.panelW).toBe(440);
  expect(sub.oneRow).toBe(true);
  expect(sub.metaW).toBe(0); // the metadata is fully gone first
  expect(sub.nameClipped).toBe(true); // and only then does the name give way
  expect(sub.nameText).toContain('ROWHELP'); // still readable: the ellipsis cuts the tail, not the head
  expect(sub.metaBeforeButtons).toBe(true);
});

// RESET and DELETE ask twice (title.js askTwice, the pipelines dialog constants): the first click fills the
// slot with the state color, a rapid double click right after arming is swallowed, the second click after
// the guard fires, and the arm window disarms on its own.
test('RESET asks twice: armed in amber, the double-click guard, the fire, the auto-disarm', async ({ page }) => {
  const name = uniq('ctxarm');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'say warm');
  await expect.poll(() => events(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length).toBe(1);
  const btn = page.locator('#preset');
  const sessions = () => events(ws).filter((e) => e.type === 'session' && e.agentId === 'arbiter' && e.sessionId).length;
  // A rapid double click right after arming is one intent: nothing fires.
  await btn.dblclick();
  await expect(btn).toHaveText('Confirm?');
  await expect(btn).toHaveClass(/\barmed\b/);
  await expect(btn).toHaveClass(/\bamber\b/);
  expect(events(ws).some((e) => e.type === 'compacted' && e.trigger === 'reset')).toBe(false);
  // The guard window passed: the second intent fires the reset.
  await page.waitForTimeout(400);
  await btn.click();
  await expect.poll(() => sessions(), { timeout: 10_000 }).toBe(2);
  await expect.poll(() => events(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length, { timeout: 15_000 }).toBe(2); // the seed turn ran
  // The arm window disarms on its own: one click arms again, nothing fires, the label returns.
  await btn.click();
  await expect(btn).toHaveText('Confirm?');
  await page.waitForTimeout(3400);
  await expect(btn).toHaveText('RESET');
  await expect(btn).not.toHaveClass(/\barmed\b/);
  await btn.click();
  await expect(btn).toHaveText('Confirm?');
  expect(sessions()).toBe(2);
});

test('DELETE asks twice: armed in red, the double-click guard, the auto-disarm, the fire', async ({ page }) => {
  const name = uniq('ctxdel');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"delhelp","task":"say hi"}');
  const node = page.locator('#nodes .node', { hasText: 'delhelp' });
  await expect(node.locator('.sub')).toHaveText(/^idle/);
  await node.press('Enter');
  const btn = page.locator('#pdelete');
  await btn.dblclick(); // the rapid second click is swallowed by the guard: the button stays armed
  await expect(btn).toHaveText('Confirm?');
  await expect(btn).toHaveClass(/\barmed\b/);
  await expect(btn).toHaveClass(/\bred\b/);
  expect(events(ws).some((e) => e.type === 'removed')).toBe(false);
  await page.waitForTimeout(3400); // past the arm window: the button disarms on its own
  await expect(btn).toHaveText('DELETE');
  await expect(btn).not.toHaveClass(/\barmed\b/);
  await btn.click();
  await expect(btn).toHaveText('Confirm?');
  await page.waitForTimeout(400);
  await btn.click();
  await expect.poll(() => events(ws).some((e) => e.type === 'removed')).toBe(true);
});

test('COMPACT asks twice: armed in amber, the double-click guard, the fire, the auto-disarm', async ({ page }) => {
  const name = uniq('ctxcpt');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'say warm');
  await expect.poll(() => events(ws).filter((e) => e.type === 'result' && e.agentId === 'arbiter').length).toBe(1);
  const btn = page.locator('#pcompact');
  await btn.dblclick();
  await expect(btn).toHaveText('Confirm?');
  await expect(btn).toHaveClass(/\barmed\b/);
  await expect(btn).toHaveClass(/\bamber\b/);
  expect(events(ws).some((e) => e.type === 'compacted')).toBe(false);
  await page.waitForTimeout(400);
  await btn.click();
  await expect.poll(() => events(ws).filter((e) => e.type === 'compacted').length).toBe(1);
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('idle');
  // The arm window disarms on its own: one click arms again, nothing fires.
  await btn.click();
  await expect(btn).toHaveText('Confirm?');
  await page.waitForTimeout(3400);
  await expect(btn).toHaveText('COMPACT');
  await expect(btn).not.toHaveClass(/\barmed\b/);
  expect(events(ws).filter((e) => e.type === 'compacted')).toHaveLength(1);
});

test('STOP asks twice: armed in red, the double-click guard, the fire, the auto-disarm', async ({ page }) => {
  const name = uniq('ctxstop');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'sleep 10000\nsay never');
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('running');
  const btn = page.locator('#pstop');
  const stops = () => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter' && e.status === 'stopped').length;
  await btn.dblclick();
  await expect(btn).toHaveText('Confirm?');
  await expect(btn).toHaveClass(/\barmed\b/);
  await expect(btn).toHaveClass(/\bred\b/);
  expect(stops()).toBe(0);
  await page.waitForTimeout(400);
  await btn.click();
  await expect.poll(() => stops()).toBe(1);
  // A running agent again: one click arms, the arm window disarms on its own, nothing fires.
  await say(page, ws, 'sleep 10000\nsay never');
  await expect.poll(() => events(ws).filter((e) => e.type === 'status' && e.agentId === 'arbiter').at(-1)?.status).toBe('running');
  await btn.click();
  await expect(btn).toHaveText('Confirm?');
  await page.waitForTimeout(3400);
  await expect(btn).toHaveText('STOP');
  await expect(btn).not.toHaveClass(/\barmed\b/);
  expect(stops()).toBe(1);
});

// An arm belongs to the agent that armed it: switching agents (or closing the panel) disarms, so the next
// click arms again instead of firing on whoever is selected now.
test('an armed STOP does not carry to another agent: the switch disarms, one click arms again', async ({ page }) => {
  const name = uniq('ctxleak');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent ' + JSON.stringify({ name: 'sleepa', task: 'sleep 30000\nsay never' }));
  const ids = () => events(ws).filter((e) => e.type === 'spawned' && e.agent.id !== 'arbiter').map((e) => e.agent.id); // the arbiter's own load event is one too
  await expect.poll(() => ids().length, { timeout: 15_000 }).toBe(1);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent ' + JSON.stringify({ name: 'sleepb', task: 'sleep 30000\nsay never' }));
  await expect.poll(() => ids().length, { timeout: 15_000 }).toBe(2);
  const [aId, bId] = ids();
  const stops = (id: string) => events(ws).filter((e) => e.type === 'status' && e.agentId === id && e.status === 'stopped').length;
  const btn = page.locator('#pstop');
  await page.locator('#nodes .node', { hasText: 'sleepa' }).press('Enter');
  await expect(btn).toBeVisible();
  await btn.click(); // armed on agent A
  await expect(btn).toHaveText('Confirm?');
  await page.locator('#nodes .node', { hasText: 'sleepb' }).press('Enter'); // the switch must disarm
  await expect(btn).toHaveText('STOP');
  await btn.click(); // arms again, does not fire on B
  await expect(btn).toHaveText('Confirm?');
  await new Promise((r) => setTimeout(r, 600)); // past the guard: had it fired, the stop would be in by now
  expect(stops(aId)).toBe(0);
  expect(stops(bId)).toBe(0);
});

test('the node menu Delete agent asks twice: armed in place, the second click deletes', async ({ page }) => {
  const name = uniq('ctxmenu');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"menuhelp","task":"say hi"}');
  const node = page.locator('#nodes .node', { hasText: 'menuhelp' });
  await expect(node.locator('.sub')).toHaveText(/^idle/);
  await node.dispatchEvent('contextmenu');
  const item = page.locator('#menu button.danger'); // the Delete item: the only danger one, and its name changes to Confirm? once armed
  await item.dblclick(); // the rapid second click is swallowed by the guard: the item stays armed
  await expect(item).toHaveText('Confirm?');
  await expect(item).toHaveClass(/\barmed\b/);
  expect(events(ws).some((e) => e.type === 'removed')).toBe(false);
  await page.waitForTimeout(400);
  await item.click();
  await expect.poll(() => events(ws).some((e) => e.type === 'removed')).toBe(true);
});

// The agent card above the log (R-agentcard): three uniform collapsible rows of one control (the 12px
// summary plus the mono pre), all collapsed by default, expand and collapse by the label click, no fold
// tail on the open block, the prompt row fed by /api/agent-prompt, the absence rules, the arbiter's two
// rows. A seeded agent through the archive log (the addFakeAgent pattern) covers the rows a live spawn
// cannot miss: no task, no cwd.
const seed = async (page: Page, ws: string, agent: { id: string; task?: string; cwd?: string; stepPrompt?: string }) => {
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  const { id, ...rest } = agent;
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), JSON.stringify({ type: 'spawned', at: Date.now(), agent: { id, name: id, task: '', cwd: '', status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter', ...rest } }) + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
};
const row = (page: Page, id: string) => page.locator(`#${id}`);
const composedOf = async (page: Page, ws: string, id: string) => (await (await page.request.get(`/api/agent-prompt?ws=${ws}&id=${encodeURIComponent(id)}`)).json()) as { text: string };

test('the agent card: three uniform rows collapsed by default, expand by label click, no fold tail', async ({ page }) => {
  const name = uniq('card3');
  const ws = await createWs(page, name);
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [ws]); // the Agent run details toggle is off by default; this spec pins the rows it hides
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent ' + JSON.stringify({ name: 'cardhelp', role: 'coder', task: 'say hi' }));
  const node = page.locator('#nodes .node', { hasText: 'cardhelp' });
  await expect(node.locator('.sub')).toHaveText(/^idle/);
  const spawned = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'cardhelp')!.agent;
  await node.press('Enter');
  const rows = [['stepprompt', 'System prompt'], ['taskrow', 'Task'], ['cwdrow', 'Working folder']] as const;
  for (const [id, label] of rows) {
    await expect(row(page, id)).toBeVisible();
    await expect(row(page, id).locator('summary')).toHaveText(label); // plain-language labels, one look
    await expect(row(page, id)).not.toHaveAttribute('open', ''); // collapsed by default, every row
    await expect(row(page, id).locator('pre')).toBeHidden();
  }
  await expect(page.locator('#cardsep')).toBeVisible(); // the house rule closes the card off the chat log
  for (const [id] of rows) {
    const r = row(page, id);
    await r.locator('summary').click(); // expand by the label click, the house details pattern
    await expect(r).toHaveAttribute('open', '');
    await expect(r.locator('pre')).toBeVisible();
    expect(await r.evaluate((e) => e.children.length), 'no fold tail: the open block holds its summary and pre only').toBe(2);
    await r.locator('summary').press('Enter'); // the keyboard collapses it again
    await expect(r).not.toHaveAttribute('open', '');
  }
  // The prompt row opens the FULL composed prompt exactly as the session start sent it: byte-equal to the
  // route, the agent's stored step prompt its tail; the route serves the captured sent_prompt event of
  // the record, not a recomposition.
  const sp = row(page, 'stepprompt');
  await sp.locator('summary').click();
  await expect(sp.locator('pre')).toHaveText((await composedOf(page, ws, spawned.id)).text);
  expect(events(ws).filter((e) => e.type === 'sent_prompt' && e.agentId === spawned.id).at(-1)?.text).toBe((await composedOf(page, ws, spawned.id)).text);
  expect(((await sp.locator('pre').textContent()) ?? '').endsWith(`\n\n${spawned.stepPrompt}`)).toBe(true);
  await expect(row(page, 'taskrow').locator('pre')).toHaveText('say hi');
  await expect(row(page, 'cwdrow').locator('pre')).toHaveText(spawned.cwd); // the plain path, a first-class row
});

test('the prompt row fetches once per agent and reads the cache on every later expand', async ({ page }) => {
  const name = uniq('cardcache');
  const ws = await createWs(page, name);
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [ws]); // the rows hidden by the off-by-default Agent run details toggle
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent ' + JSON.stringify({ name: 'cachehelp', role: 'coder', task: 'say hi' }));
  const node = page.locator('#nodes .node', { hasText: 'cachehelp' });
  await expect(node.locator('.sub')).toHaveText(/^idle/);
  await node.press('Enter');
  const sp = row(page, 'stepprompt');
  let asks = 0;
  page.on('request', (r) => { if (r.url().includes('/api/agent-prompt')) asks++; });
  const want = (await composedOf(page, ws, events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'cachehelp')!.agent.id)).text;
  await sp.locator('summary').click(); // the first expand fetches
  await expect(sp.locator('pre')).toHaveText(want);
  await sp.locator('summary').click(); // collapse
  await sp.locator('summary').click(); // a re-expand reads the cache, no refetch
  await expect(sp.locator('pre')).toHaveText(want);
  await page.locator('#core').click({ force: true }); // away and back: the entry keeps the cached text
  await node.press('Enter');
  await expect(sp.locator('pre')).toBeHidden(); // the switch reseals the row: collapsed by default again
  await sp.locator('summary').click();
  await expect(sp.locator('pre')).toHaveText(want);
  expect(asks, 'exactly one /api/agent-prompt request for the agent').toBe(1);
});

test('the card absence rules; the arbiter two-row card', async ({ page }) => {
  const name = uniq('cardabs');
  const ws = await createWs(page, name);
  // Both seeds before open (the addFakeAgent pattern): a restore while the page is open replays through
  // no stream the client holds, so the nodes of agents seeded after open never appear.
  await seed(page, ws, { id: 'noctx' }); // no step prompt, no task, no cwd
  await seed(page, ws, { id: 'sponly', stepPrompt: 'You are the step: write it once.' }); // a step prompt alone, no task, no cwd
  await seed(page, ws, { id: 'cwdfull', cwd: tmp('cardcwd') }); // a cwd alone
  await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { card: true } })), [ws]); // the rows hidden by the off-by-default Agent run details toggle
  await open(page, name);
  await page.locator('#nodes .node', { hasText: 'noctx' }).press('Enter');
  await expect(row(page, 'stepprompt')).toBeVisible(); // every agent runs on a composed system prompt: the row never hides
  await expect(row(page, 'stepprompt').locator('summary')).toHaveText('System prompt');
  await expect(row(page, 'stepprompt').locator('pre')).toBeHidden(); // no stored capture, no fetch yet: the closed row is empty
  await expect(row(page, 'taskrow')).toBeHidden(); // no task: no Task row
  await expect(row(page, 'cwdrow')).toBeHidden(); // no cwd: no Working folder row
  await expect(page.locator('#cardsep')).toBeVisible(); // the prompt row alone carries the card
  await row(page, 'stepprompt').locator('summary').click();
  await expect(row(page, 'stepprompt').locator('pre')).toContainText('shared board'); // an agent from before the capture: the route falls back to the recomposition
  await page.locator('#nodes .node', { hasText: 'sponly' }).press('Enter');
  await expect(row(page, 'stepprompt')).toBeVisible(); // the prompt row alone carries the card
  await expect(row(page, 'stepprompt').locator('summary')).toHaveText('System prompt');
  await expect(row(page, 'taskrow')).toBeHidden();
  await expect(row(page, 'cwdrow')).toBeHidden();
  await expect(page.locator('#cardsep')).toBeVisible(); // the prompt-only cell of the separator rule, the exact bug of the fix round
  await page.locator('#nodes .node', { hasText: 'cwdfull' }).press('Enter');
  await expect(row(page, 'cwdrow')).toBeVisible();
  await expect(row(page, 'cwdrow').locator('summary')).toHaveText('Working folder');
  await expect(row(page, 'stepprompt')).toBeVisible(); // the prompt row shows without a step prompt too
  await expect(row(page, 'taskrow')).toBeHidden();
  await expect(page.locator('#cardsep')).toBeVisible(); // one row shows: the separator is back
  // The arbiter: the same card, two rows only. "System prompt", the full jarvis prompt inside; no Task
  // row, its stored task is empty.
  await page.locator('#core').click({ force: true });
  await expect(row(page, 'stepprompt')).toBeVisible();
  await expect(row(page, 'stepprompt').locator('summary')).toHaveText('System prompt');
  await expect(row(page, 'taskrow')).toBeHidden();
  await expect(row(page, 'cwdrow').locator('summary')).toHaveText('Working folder');
  await expect(row(page, 'cwdrow').locator('pre')).toHaveText(await page.evaluate(() => (window as any).agents.get('arbiter').agent.cwd as string));
  await row(page, 'stepprompt').locator('summary').click();
  await expect(row(page, 'stepprompt').locator('pre')).toContainText('You are Jarvis');
});
