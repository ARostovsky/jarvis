import { test, expect, createWs, open, uniq, say, events, post, patch } from '../helpers.ts';

const line = (page: import('@playwright/test').Page, text: string) => page.locator('#log div:not(.user)').filter({ hasText: new RegExp(`^${text}$`) });

test('an error result: status error, the log says why, the next message works', async ({ page }) => {
  const name = uniq('fail');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'say partial\nfail error_during_execution\nsay never');
  await expect(page.locator('#core')).toHaveClass(/\berror\b/);
  await expect(page.locator('#log .result')).toHaveText(/error: error_during_execution · \$0\.000/);
  await expect(page.locator('#log .result')).toHaveClass('result err'); // a failed turn's result line is red, done and stopped stay cyan
  await expect(line(page, 'partial')).toBeVisible();
  await expect(line(page, 'never')).toHaveCount(0); // the turn ended at the error
  expect(events(id).filter((e) => e.type === 'status' && e.agentId === 'arbiter').map((e) => e.status).slice(-2)).toEqual(['running', 'error']);

  await page.fill('#dinput', 'say recovered');
  await page.locator('#dinput').press('Enter');
  await expect(line(page, 'recovered')).toBeVisible();
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
  await expect(page.locator('#log .result').last()).toHaveText(/done · \$0\.000/);
  await expect(page.locator('#log .result').last()).toHaveClass('result');
  await page.reload(); // the replayed log tells the two turns apart too
  await expect(page.locator('#log .result')).toHaveText([/error: error_during_execution/, /done/]);
  await expect(page.locator('#log .result')).toHaveClass(['result err', 'result']); // the replay keeps the red err class
});

// A crash without a result line: the session ended text event carries failed: true, so the chat line is red.
test('a session that throws mid-stream: the session ended line is red and flagged failed', async ({ page }) => {
  const name = uniq('crash');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'say partial\napithrow server_error');
  const ended = line(page, 'session ended: Claude Code returned an error result: odd text');
  await expect(ended).toBeVisible();
  await expect(ended).toHaveClass('err'); // red: a crash, not the agent's words
  expect(events(id).find((e) => e.type === 'text' && String(e.text).startsWith('session ended: ')).failed).toBe(true);
  await page.reload(); // the replay keeps the red class
  await open(page, name);
  await expect(line(page, 'session ended: Claude Code returned an error result: odd text')).toHaveClass('err');
});

test('an agent that ends with an error reports it to Jarvis', async ({ page }) => {
  const name = uniq('failagent');
  const id = await createWs(page, name);
  await open(page, name);
  // The turn limit lives on the squad now (plan 3.4): a squad with a low maxTurns, the workspace on it.
  const squad = await (await post(page, '/api/squads/create', { name: 'limits squad', limits: { maxTurns: 7 }, roles: [{ id: 'worker', description: 'works', model: 'haiku' }] })).json();
  expect(squad.id).toMatch(/^s-/);
  expect((await patch(page, '/api/workspaces/squad', { ws: id, squadId: squad.id })).status()).toBe(204);
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"breaks","task":"fail error_max_turns","role":"worker"}');
  const node = page.locator('#nodes .node', { hasText: 'breaks' });
  await expect(node).toHaveClass(/\berror\b/);
  const agentId = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'breaks').agent.id;
  // The routed event carries the header and the server note, no preview of the body; the parent still receives the full message.
  await expect.poll(() => events(id).find((e) => e.type === 'routed' && e.from === agentId)?.text).toBe(`[agent ${agentId} finished, status error, report 22 chars]\n[server: stopped by the turn limit, maxTurns 7; the squad's limits]`);
});

test('a refused /send keeps the typed text and the draft; one request in flight; success clears', async ({ page }) => {
  const name = uniq('refused');
  const id = await createWs(page, name);
  await open(page, name);
  await page.locator('#core').click({ force: true }); // the node pulses, so it is never stable
  let sends = 0;
  await page.route('**/api/send', async (route) => {
    sends++;
    await new Promise((r) => setTimeout(r, 300)); // in flight long enough for a second Enter
    await route.fulfill({ status: 400, body: 'agent refused: ' + 'x'.repeat(120) });
  });
  await page.fill('#dinput', 'say precious');
  await page.locator('#dinput').press('Enter');
  await page.locator('#dinput').press('Enter');
  await expect(page.locator('#toast')).toContainText('send failed: agent refused: xxx');
  expect(sends).toBe(1);
  await page.getByRole('button', { name: 'Dismiss error' }).click(); // the open panel must not cover the button
  await expect(page.locator('#toast')).toBeHidden();
  await expect(page.locator('#dinput')).toHaveValue('say precious');

  await page.unroute('**/api/send');
  await page.reload(); // the draft is saved on pagehide: the refused text survives it
  await open(page, name);
  await page.locator('#core').click({ force: true });
  await expect(page.locator('#dinput')).toHaveValue('say precious');
  await page.locator('#dinput').press('Enter');
  await expect(page.locator('#dinput')).toHaveValue('');
  await expect(line(page, 'precious')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis.drafts') ?? '{}'))).not.toHaveProperty(`${id}/arbiter`);
});

test('a network failure on /send shows a toast and keeps the text', async ({ page, errors }) => {
  const name = uniq('offline');
  await createWs(page, name);
  await open(page, name);
  await page.locator('#core').click({ force: true });
  await page.route('**/api/send', (route) => route.abort());
  await page.fill('#dinput', 'say kept');
  await page.locator('#dinput').press('Enter');
  await expect(page.locator('#toast')).toContainText('send failed:');
  await expect(page.locator('#dinput')).toHaveValue('say kept');
  expect(errors.splice(0)).toEqual(['console: Failed to load resource: net::ERR_FAILED']); // the browser logs the aborted request itself
});

test('a sent text does not come back as a draft after the panel was closed', async ({ page }) => {
  const name = uniq('moved');
  const id = await createWs(page, name);
  await open(page, name);
  await page.locator('#core').click({ force: true });
  await page.route('**/api/send', async (route) => { await new Promise((r) => setTimeout(r, 300)); await route.continue(); });
  await page.fill('#dinput', 'say gone\n');
  await page.locator('#dinput').press('Enter');
  await page.keyboard.press('Escape'); // closes the panel while /send is in flight
  await expect.poll(() => page.evaluate((k) => JSON.parse(localStorage.getItem('jarvis.drafts') ?? '{}')[k], `${id}/arbiter`)).toBeUndefined();
});

test('Enter on the focused × hides the toast and does not open the chat', async ({ page }) => {
  const name = uniq('enter');
  await createWs(page, name);
  await open(page, name);
  await page.keyboard.press('Escape'); // close the panel
  await expect(page.locator('#panel')).not.toHaveClass(/\bopen\b/);
  await page.evaluate(() => (window as any).toast('boom'));
  await expect(page.locator('#toast')).toBeVisible();
  await page.locator('#toastClose').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#toast')).toBeHidden();
  await expect(page.locator('#panel')).not.toHaveClass(/\bopen\b/);
});
