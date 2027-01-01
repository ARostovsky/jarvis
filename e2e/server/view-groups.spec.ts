import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { test, expect, createWs, open, post, uniq, tmp, callTool, DATA } from '../helpers.ts';
import { writeServerConfigs } from '../runners-config-file.ts';

// The VIEW menu's grouped composition: three labeled groups with the rows alphabetical inside each, divided by the
// PCM-style rule; no Inputs row (the user's own messages are never hidden); the Pipeline notices toggle, off by
// default, absent in a workspace without pipelines, hiding exactly the autoscale pool chat lines; the Agent run
// details toggle, off by default, hiding the agent card's three detail rows and their separator as one block
// while the card head stays; and
// JARVIS_DEBUG_LOGS on a server of its own forcing every toggle checked and every panel shown over stored-off
// values, the toggles sitting disabled behind a note that names the flag, and a handoff restart dropping the
// shell flag so the menu answers the stored state again.

// The menu's whole reading order: one entry per direct child (an hr reads as the group divider).
const readMenu = (menu: Locator) => menu.evaluate((m) => [...m.children].map((c) => (c.tagName === 'HR' ? '|' : (c.textContent ?? '').replace('inherited', '').trim())));

test('the arbiter menu: Agent lines and Chat details and Panels, alphabetical rows, no Inputs row, no Pipeline notices without pipelines', async ({ page }) => {
  const notes = tmp('vgn'), name = uniq('vgrp');
  const ws = await createWs(page, name, { notes });
  writeFileSync(join(notes, 'workspaces', ws, 'open-items.md'), '- [ ] 01-02-2026 one open item\n');
  await open(page, name);
  await expect(page.locator('#panels section.pn[data-panel="open-items"]')).toBeVisible();
  await page.locator('#pview').click();
  const menu = page.locator('#viewMenu');
  await expect(menu).toHaveClass(/open/);
  // the groups with their rows in order, the dividers between them, the panels group, the default action last
  expect(await readMenu(menu)).toEqual([
    'Jarvis (agents inherit this)', 'Agent lines', 'Board notes', 'Messages to agents', 'Reports from agents', 'Tool calls', '|',
    'Chat details', 'Agent run details', 'Costs', 'Timestamps', '|', 'Panels', 'Metrics', 'Open items', 'USE AS DEFAULT FOR ALL WORKSPACES',
  ]);
  // the rows keep the built-in defaults, the panels start shown
  expect(await menu.locator('label input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).checked))).toEqual([true, true, false, false, false, true, false, true, true]);
});

test('a sub-agent menu: the same groups, every row inherited, RESET TO INHERITED once the agent owns a setting', async ({ page }) => {
  const name = uniq('vsub');
  const ws = await createWs(page, name);
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), JSON.stringify({ type: 'spawned', at: Date.now(), agent: { id: 'subview', name: 'subview', task: '', cwd: tmp('agent'), status: 'idle', lastText: '', costUsd: 0, parentId: 'arbiter' } }) + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  await page.locator('#nodes .node', { hasText: 'subview' }).press('Enter');
  await page.locator('#pview').click();
  const menu = page.locator('#viewMenu');
  await expect(menu).toHaveClass(/open/);
  expect(await readMenu(menu)).toEqual([
    'subview', 'Agent lines', 'Board notes', 'Messages to agents', 'Reports from agents', 'Tool calls', '|',
    'Chat details', 'Agent run details', 'Costs', 'Timestamps', '|',
  ]); // no Panels group (panels are the arbiter's) and no action: the agent owns no setting yet
  await expect(menu.locator('small').filter({ hasText: 'inherited' })).toHaveCount(7); // every row: nothing of its own
  await menu.locator('label').filter({ hasText: 'Tool calls' }).locator('input').check();
  await expect(menu.getByRole('button', { name: 'RESET TO INHERITED' })).toBeVisible(); // the own setting put the action on
  await expect(menu.locator('small').filter({ hasText: 'inherited' })).toHaveCount(6); // the row the agent owns lost its marker
});

test('Pipeline notices: off by default, the row needs a pipeline in the workspace, and it hides exactly the autoscale pool lines', async ({ page }) => {
  const name = uniq('vpn');
  const ws = await createWs(page, name);
  // the chat lines a finished run leaves: the autoscale pool line (pn) and a plain escalation (no pn), in both the
  // old log format (no pipe flag) and the current one (pipe: the green pipeline tier)
  expect((await post(page, '/api/workspaces/archive', { ws })).ok()).toBe(true);
  appendFileSync(join(DATA, 'archive', ws, 'events.jsonl'), [
    JSON.stringify({ type: 'text', at: Date.now(), agentId: 'arbiter', text: 'autoscale grows the pool of demo: 1 -> 2', notice: true, pn: true }),
    JSON.stringify({ type: 'text', at: Date.now(), agentId: 'arbiter', text: 'ESCALATE: i2 b attempt 1/2: needs a human', notice: true }),
    JSON.stringify({ type: 'text', at: Date.now(), agentId: 'arbiter', text: 'autoscale shrinks the pool of demo: 2 -> 1: queue empty', notice: true, pn: true, pipe: true }),
    JSON.stringify({ type: 'text', at: Date.now(), agentId: 'arbiter', text: 'budget: $8.00 of $10.00 spent (80%)', notice: true, pipe: true }),
  ].join('\n') + '\n');
  expect((await post(page, '/api/workspaces/restore', { id: ws })).ok()).toBe(true);
  await open(page, name);
  const pnLine = page.locator('#log .pn').filter({ hasText: 'autoscale grows the pool' });
  const escLine = page.locator('#log div').filter({ hasText: 'ESCALATE: i2 b' });
  const pnPipeLine = page.locator('#log .pn').filter({ hasText: 'autoscale shrinks the pool' });
  const pipeLine = page.locator('#log .pipe').filter({ hasText: 'budget: $8.00' });
  await expect(escLine).toBeVisible();
  await expect(pnLine).toHaveCount(1); // the class the filter hides
  await expect(pnLine).toBeHidden(); // the toggle is off by default
  // the color tier classes: pipe green on both pipeline lines, pn kept beside it on the autoscale subset, and a
  // log from before pipe existed keeps the bare pn (old pool line) and falls to the notice tier (old escalation)
  await expect(pnPipeLine).toHaveClass('pn pipe');
  await expect(pipeLine).toHaveClass('pipe');
  await expect(pnLine).toHaveClass('pn');
  await expect(escLine).toHaveClass('notice');
  await expect(pnPipeLine).toBeHidden(); // the new pool line hides behind the same off-by-default toggle
  await page.locator('#pview').click();
  const menu = page.locator('#viewMenu');
  await expect(menu.locator('label').filter({ hasText: 'Pipeline notices' })).toHaveCount(0); // no pipeline: no row at all
  // a started pipeline puts the row on: summary() carries the count the workspaces poll spreads
  const file = join(tmp('pipe'), 'vpn.yaml');
  writeFileSync(file, 'pipeline: vpn\nversion: 2\nsource: {kind: list, items: [{id: i1, title: One}]}\ngoal: {done: all}\npool: 1\npool_autoscale: {metrics: [{name: load, actionRow: action}], every: 3600, min: 1, max: 3}\nstart: a\nsteps:\n  a:\n    agent: {name: wa, role: coder}\n    workdir: none\n    prompt: say step a {{item.id}}\n    on: {verified: done, failed: escalate}\n');
  await callTool(page, ws, 'pipeline_start', { spec: file });
  await expect.poll(async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === ws)?.pipelines).toBeGreaterThan(0);
  await page.mouse.click(1, 1); // an outside press closes the menu
  await page.waitForTimeout(2100); // one workspaces poll: the page learns the count
  await page.locator('#pview').click(); // the menu re-renders on open
  const pnToggle = menu.locator('label').filter({ hasText: 'Pipeline notices' }).locator('input');
  await expect(pnToggle).toBeVisible();
  await expect(pnToggle).not.toBeChecked(); // default off, also with a pipeline
  await expect(pnLine).toBeHidden();
  await pnToggle.check();
  await expect(pnLine).toBeVisible(); // the toggle shows exactly the pool lines
  await expect(pnPipeLine).toBeVisible(); // both formats of the pool line, old and new
  await expect(escLine).toBeVisible(); // the plain escalation never hides behind it
  await expect(pipeLine).toBeVisible(); // the budget line carries no pn, so the toggle never hides it
  await pnToggle.uncheck();
  await expect(pnLine).toBeHidden();
  await expect(pnPipeLine).toBeHidden();
});

// The Agent run details toggle: off by default, it hides the agent card's three detail rows and their separator
// as one block while the card head stays, and its per-workspace setting persists over a reload.
test('Agent run details: off by default the card detail rows and their separator hide as one block, the toggle shows them and persists', async ({ page }) => {
  const name = uniq('vcard');
  await createWs(page, name);
  await open(page, name);
  // the arbiter card holds two rows (System prompt, Working folder); off by default the whole block is gone, the head stays
  await expect(page.locator('#stepprompt')).toBeHidden();
  await expect(page.locator('#cwdrow')).toBeHidden();
  await expect(page.locator('#cardsep')).toBeHidden();
  await expect(page.locator('#ptitle')).toBeVisible(); // the card head never hides behind the toggle
  await page.locator('#pview').click();
  const menu = page.locator('#viewMenu');
  const card = menu.locator('label').filter({ hasText: 'Agent run details' }).locator('input');
  await expect(card).not.toBeChecked();
  await card.check();
  await expect(page.locator('#stepprompt').locator('summary')).toHaveText('System prompt');
  await expect(page.locator('#cwdrow').locator('summary')).toHaveText('Working folder');
  await expect(page.locator('#taskrow')).toBeHidden(); // no stored task: no Task row, whatever the toggle says
  await expect(page.locator('#cardsep')).toBeVisible();
  await open(page, name); // a reload replays the page: the per-workspace setting persists
  await expect(page.locator('#stepprompt')).toBeVisible();
  await expect(page.locator('#cwdrow')).toBeVisible();
});

// JARVIS_DEBUG_LOGS=1 on a server of its own: the state batch carries debug, and the UI forces every toggle checked
// and every panel shown over stored-off values.
const PORT = MAIN_PORT + 1050;
const URL = `http://127.0.0.1:${PORT}`;
test.describe('with JARVIS_DEBUG_LOGS on', () => {
  let server: ChildProcess | undefined;
  test.use({ baseURL: URL, cutStream: true }); // the restart test cuts the open event stream on the handoff
  test.afterEach(async ({ page }) => {
    await page.close(); // the page holds the event stream open: stopping the server first would make the browser log a cut stream
    if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; }
    server = undefined;
  });
  test('every toggle is checked and every panel shown, whatever the stored-off values say', async ({ page }) => {
    const data = tmp('vdbg'), config = tmp('vdbgcfg');
    writeServerConfigs(data);
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_DEBUG_LOGS: '1' }, stdio: ['ignore', 'ignore', 'ignore'] });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
    const send = (path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
    const notes = tmp('vnotes'), name = uniq('vdbg');
    const ws = (await (await send('/api/workspaces', { name, notes })).json()).id;
    writeFileSync(join(notes, 'workspaces', ws, 'open-items.md'), '- [ ] 01-02-2026 one open item\n');
    // stored-off values: every log filter off for the arbiter, the card rows hidden by hand, the Open items panel hidden by hand
    await page.addInitScript(([id]) => {
      localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { report: false, outgoing: false, tool: false, note: false, card: false, cost: false, ts: false } }));
      localStorage.setItem(`jarvis.panels.${id}`, JSON.stringify({ 'open-items': { hidden: true } }));
    }, [ws]);
    await open(page, name);
    const mark = uniq('mark');
    await send('/api/say', { ws, text: ['bash echo hello', `say ${mark}`].join('\n') });
    // the user echo line (`⇐ user: ... say ${mark}`) carries the mark too: exclude it, assert the reply only
    await expect(page.locator('#log div').filter({ hasText: mark, hasNotText: '⇐ user:' })).toBeVisible();
    await expect(page.locator('#log .tool').filter({ hasText: 'Bash' })).toBeVisible(); // tool calls stay shown, stored off or not
    await expect(page.locator('#log .cost').last()).toBeVisible();
    await expect(page.locator('#panels section.pn[data-panel="open-items"]')).toBeVisible(); // hidden by hand, shown anyway
    await page.locator('#pview').click();
    const menu = page.locator('#viewMenu');
    await expect(menu).toHaveClass(/open/);
    for (const label of ['Board notes', 'Messages to agents', 'Reports from agents', 'Tool calls', 'Agent run details', 'Costs', 'Timestamps']) await expect(menu.locator('label').filter({ hasText: label }).locator('input')).toBeChecked();
    await expect(page.locator('#cwdrow')).toBeVisible(); // the card's detail rows show too, stored off or not
    await expect(menu.locator('label').filter({ hasText: 'Open items' }).locator('input')).toBeChecked();
    await expect(menu.locator('label').filter({ hasText: 'Pipeline notices' })).toHaveCount(0); // no pipeline in this workspace: the row needs one
    // the forced state does not pretend to be clickable: the toggles sit disabled behind a note naming the flag
    for (const label of ['Tool calls', 'Costs', 'Open items']) await expect(menu.locator('label').filter({ hasText: label }).locator('input')).toBeDisabled();
    await expect(menu.getByText('JARVIS_DEBUG_LOGS on: every line and panel is forced shown', { exact: false })).toBeVisible();
  });

  // The shell flags are one start's diagnostics: a handoff restart drops every shell JARVIS_* (JARVIS_DEBUG_LOGS
  // gone, the stuck all-checked menu answers again, the way out of a debug session that plain `jarvis restart`
  // could not provide before). The env file below names none of them, so nothing re-applies them in the child.
  // JARVIS_LAG_MS=0 makes the old process log an event-loop-lag line within its first one-second sample, and
  // every request over the zero slow-request threshold logs, so the new server.log staying free of both proves
  // the child dropped the trio.
  test('a handoff restart drops the shell flag: the toggles answer the stored state again', async ({ page }) => {
    const data = tmp('vrst'), config = tmp('vrstcfg');
    writeServerConfigs(data);
    // the child re-reads this file (JARVIS_ENV_FILE is the one JARVIS_* the handoff keeps): the fake SDK for
    // the boot's imports, and the worker defaults the child must not lose when its shell copies are dropped
    const envFile = join(config, 'env-file');
    writeFileSync(envFile, `JARVIS_FAKE_SDK=${join(import.meta.dirname, '..', 'fake-sdk.ts')}\nJARVIS_TMPGUARD=0\nJARVIS_SEED_COLLECTORS=0\n`);
    server = spawn(process.execPath, ['src/server/server.ts'], { env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts'), JARVIS_ENV_FILE: envFile, JARVIS_DEBUG_LOGS: '1', JARVIS_LAG_MS: '0', JARVIS_SLOW_EXEC_MS: '0', JARVIS_SLOW_REQUEST_MS: '0' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    server.stderr!.on('data', (c) => { err += c; });
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
    await expect.poll(() => err, { timeout: 10_000 }).toContain('event loop lag'); // the shell lag threshold is live in this process
    const send = (path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
    const notes = tmp('vnotes'), name = uniq('vrst');
    const ws = (await (await send('/api/workspaces', { name, notes })).json()).id;
    await page.addInitScript(([id]) => localStorage.setItem(`jarvis.view.${id}`, JSON.stringify({ arbiter: { report: false, outgoing: false, tool: false, note: false, card: false, cost: false, ts: false } })), [ws]);
    await open(page, name);
    await page.locator('#pview').click();
    const toolCalls = page.locator('#viewMenu').locator('label').filter({ hasText: 'Tool calls' }).locator('input');
    await expect(toolCalls).toBeChecked();
    await expect(toolCalls).toBeDisabled(); // the flag forces it on and unclickable
    const before = (await (await fetch(`${URL}/api/boot`)).json()).pid;
    expect((await send('/api/restart', {})).ok()).toBe(true);
    // the boot probe answers 503 while the restart runs, then the new pid
    const bootPid = async () => { try { const r = await fetch(`${URL}/api/boot`); return r.ok ? (await r.json()).pid : 0; } catch { return 0; } };
    let child = 0;
    await expect.poll(async () => { const p = await bootPid(); if (p > 0 && p !== before) child = p; return p > 0 && p !== before; }, { timeout: 60_000 }).toBe(true);
    expect(child).toBeGreaterThan(0);
    // the child dropped the latency pair with the debug flag: its fresh server.log holds no lag or slow line in
    // the window where the carried-over thresholds (0) would have logged both within the first seconds
    await page.waitForTimeout(3500);
    const childLog = readFileSync(join(data, 'jarvis', 'server.log'), 'utf8');
    expect(childLog).not.toContain('event loop lag');
    expect(childLog).not.toContain('slow ');
    await open(page, name); // a fresh page reads the new state batch: no debug flag, so the stored-off rows render unchecked
    await page.locator('#pview').click();
    await expect(toolCalls).not.toBeChecked();
    await expect(toolCalls).toBeEnabled();
    await toolCalls.check(); // the click answers again
    await expect(toolCalls).toBeChecked();
    // afterEach kills the old process only: the handoff child is this test's to stop, and its port must go free
    process.kill(child);
    await expect.poll(() => fetch(`${URL}/api/workspaces`).then(() => false, () => true), { timeout: 15_000 }).toBe(true);
  });
});
