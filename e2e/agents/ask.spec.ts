import { test, expect, createWs, open, uniq, say, post, events, type Page } from '../helpers.ts';

// The fake's perm command calls canUseTool and says what came back: "allow <input>" or "deny <message>".
const reply = (page: Page, start: string) => page.locator('#log div:not(.user)').filter({ hasText: new RegExp(`^${start}`) });
const panes = (page: Page) => page.locator('#askPanes .ask-pane');
const pill = (page: Page) => page.locator('#askPill');

test('a permission prompt: allowed in the UI, the session gets the input back', async ({ page }) => {
  const name = uniq('perm');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"rm -rf build"}');
  const pane = panes(page);
  await expect(pane).toContainText('arbiter wants Bash');
  await expect(pane.locator('pre')).toContainText('"command": "rm -rf build"');
  await expect(page.locator('#askDlg')).toBeVisible(); // the first live ask opens the dialog by itself
  await expect(page.locator('#askSub')).toHaveText('1 waiting');
  await expect(page.locator('#core')).toHaveClass(/\bwaiting\b/);
  await page.reload(); // a live ask is part of the snapshot
  await page.waitForFunction('es.readyState === 1 && !replaying');
  await expect(page.locator('#askDlg')).not.toBeVisible(); // the replayed ask docks quietly: no auto-open
  await expect(pill(page)).toBeVisible();
  await expect(page.locator('#askPillN')).toHaveText('1');
  await pill(page).click();
  await expect(page.locator('#askDlg')).toBeVisible();
  await expect(pane).toContainText('arbiter wants Bash');
  await pane.getByRole('button', { name: 'ALLOW' }).click();
  await expect(pane).toHaveCount(0);
  await expect(page.locator('#askDlg')).not.toBeVisible(); // the last pane is gone: back to the pill
  await expect(pill(page)).toBeHidden();
  await expect(reply(page, 'allow')).toHaveText('allow {"command":"rm -rf build"}');
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});

// The anti-sleep guard rides the PreToolUse hook, ahead of the permission pipeline: a blind foreground sleep over
// 30 seconds is denied outright, no ask pane - on the canUseTool path (perm) and on the auto-mode path alike,
// where the SDK would run the call without asking (bash) and only the hook sees it.
test('a blind foreground sleep over 30s: the guard denies it without an ask', async ({ page }) => {
  const name = uniq('sleepguard');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"sleep 60"}');
  await expect(reply(page, 'deny That command sleeps')).toContainText('end the turn instead of sleeping or polling');
  await expect(panes(page)).toHaveCount(0); // the guard decides before the ask is emitted
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
  // auto mode deems the same sleep safe and would run it without canUseTool: the hook still denies it.
  await say(page, id, 'bash sleep 60');
  await expect(reply(page, 'deny That command sleeps').last()).toContainText('run_in_background: true');
  await expect(panes(page)).toHaveCount(0);
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});

test('a permission prompt: denied in the UI, the session gets the denial', async ({ page }) => {
  const name = uniq('deny');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Write {"file_path":"/tmp/x","content":"y"}');
  const pane = panes(page);
  await expect(pane).toContainText('arbiter wants Write');
  await pane.getByRole('button', { name: 'DENY' }).click();
  await expect(pane).toHaveCount(0);
  await expect(reply(page, 'deny')).toHaveText('deny User denied');
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});

test('AskUserQuestion: the picked option and the note reach the session', async ({ page }) => {
  const name = uniq('askq');
  const id = await createWs(page, name);
  await open(page, name);
  const questions = [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cold' }] }];
  await say(page, id, `perm AskUserQuestion ${JSON.stringify({ questions })}`);
  const pane = panes(page);
  await expect(pane).toContainText('arbiter asks');
  await expect(pane).toContainText('Which color?');
  const answer = pane.getByRole('button', { name: 'ANSWER' });
  await expect(answer).toBeDisabled();
  await pane.getByRole('button', { name: /^Blue/ }).click();
  const notes = pane.getByPlaceholder('Notes for the agent (optional)…');
  // N6O-2 / Q15 FIT: the pane input keeps the bare look (transparent, framed, the UI font) at the
  // compact 28px row height and the 12.5px type of the ask card
  await expect(notes).toHaveCSS('padding', '0px 10px');
  await expect(notes).toHaveCSS('height', '28px');
  await expect(notes).toHaveCSS('font-size', '12.5px');
  await expect(notes).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(notes).toHaveCSS('border-top-width', '1px');
  await expect(notes).toHaveCSS('font-family', 'Rajdhani, sans-serif');
  await notes.fill('navy is fine');
  await answer.click();
  await expect(pane).toHaveCount(0);
  const input = { questions, answers: { 'Which color?': 'Blue' }, annotations: { 'Which color?': { notes: 'navy is fine' } } };
  await expect(reply(page, 'allow')).toHaveText(`allow ${JSON.stringify(input)}`);
});

test('AskUserQuestion: SKIP denies it', async ({ page }) => {
  const name = uniq('askskip');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm AskUserQuestion {"questions":[{"question":"Go on?","header":"Go","multiSelect":false,"options":[{"label":"Yes"},{"label":"No"}]}]}');
  await panes(page).getByRole('button', { name: 'SKIP' }).click();
  await expect(panes(page)).toHaveCount(0);
  await expect(reply(page, 'deny')).toHaveText('deny User denied');
});

test('STOP while a prompt waits: the prompt goes away and the next message resumes', async ({ page }) => {
  const name = uniq('askstop');
  const id = await createWs(page, name);
  await open(page, name);
  await say(page, id, 'perm Bash {"command":"ls"}');
  await expect(panes(page)).toHaveCount(1);
  await page.keyboard.press('Escape'); // the open dialog covers STOP: collapse to the pill, the pane stays
  await page.locator('#pstop').click(); // STOP asks twice: the first click only arms it
  await page.waitForTimeout(400);
  await page.locator('#pstop').click();
  await expect(panes(page)).toHaveCount(0);
  await expect(page.locator('#core')).toHaveClass(/\bstopped\b/);
  await say(page, id, 'say back');
  await expect(reply(page, 'back')).toHaveText('back');
  await expect(page.locator('#core')).toHaveClass(/\bidle\b/);
});

test('STOP in the middle of a turn keeps the cost of that turn and the agent stays stopped', async ({ page }) => {
  const id = await createWs(page, uniq('stopcost'));
  await say(page, id, 'cost 0.5', 'sleep 30000', 'say never');
  await expect.poll(async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)?.running).toBe(1);
  expect((await post(page, '/api/stop', { ws: id, id: 'arbiter' })).ok()).toBe(true);
  await expect.poll(() => events(id).find((e) => e.type === 'result')?.costUsd).toBe(0.5);
  expect(events(id).filter((e) => e.type === 'status').at(-1).status).toBe('stopped');
});

test('a message after STOP once the interrupted result is in: a new session resumes and runs it', async ({ page }) => {
  const id = await createWs(page, uniq('stopmsg'));
  await say(page, id, 'sleep 30000', 'say never');
  await expect.poll(async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)?.running).toBe(1);
  await post(page, '/api/stop', { ws: id, id: 'arbiter' });
  await say(page, id, 'cost 0.7', 'sleep 6000', 'say back');
  await expect.poll(() => events(id).filter((e) => e.type === 'result').at(-1)?.costUsd, { timeout: 15000 }).toBe(0.7);
  expect(events(id).filter((e) => e.type === 'text').at(-1).text).toBe('back');
  expect(events(id).filter((e) => e.type === 'status').at(-1).status).toBe('idle');
});

test('a message after STOP but before the interrupted result: the turn is not an error and the queued turn runs', async ({ page }) => {
  const id = await createWs(page, uniq('stopslow'));
  await say(page, id, 'slowinterrupt 1500', 'sleep 30000', 'say never');
  await expect.poll(async () => (await (await page.request.get('/api/workspaces')).json()).workspaces.find((w: any) => w.id === id)?.running).toBe(1);
  await post(page, '/api/stop', { ws: id, id: 'arbiter' });
  await say(page, id, 'cost 0.7', 'sleep 6000', 'say back');
  await expect.poll(() => events(id).filter((e) => e.type === 'result').at(-1)?.costUsd, { timeout: 15000 }).toBe(0.7);
  expect(events(id).filter((e) => e.type === 'text').at(-1).text).toBe('back');
  expect(events(id).some((e) => e.type === 'status' && e.status === 'error')).toBe(false);
  expect(events(id).filter((e) => e.type === 'status').at(-1).status).toBe('idle');
});
