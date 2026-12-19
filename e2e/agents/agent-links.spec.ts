import { execFileSync } from 'node:child_process';
import { test, expect, createWs, open, uniq, tmp, say, events } from '../helpers.ts';

// An agent id in a chat line (the "⇒ id:" task line the parent's log shows, the "[agent id finished]" report) is a link that opens that agent's chat, the same select as a node click. Ids the workspace does not know stay text, and markup an agent says never becomes elements.
test('agent ids in chat lines are links that open the agent chat; unknown ids and markup stay text', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf-8', stdio: 'pipe' }).trim();
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  await page.addInitScript(() => localStorage.setItem('jarvis.view.default', JSON.stringify({ report: true }))); // the report line is hidden by the default view
  const name = uniq('aids');
  const ws = await createWs(page, name, { project: repo });
  await open(page, name);
  const ghost = 'ghost-4m4m4';
  const payload = '<img src=x onerror="window.__pwn=1"> helper done';
  expect((await say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'helper', task: `see also ${ghost}: no such agent\nsay ${payload}` })}`)).ok()).toBe(true);
  const agent = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent;
  await expect.poll(agent).toBeTruthy();
  const id = agent().id;
  const link = (cls: string) => page.locator(`#log .${cls} a.agent-link`).filter({ hasText: id });
  await expect(link('outgoing')).toBeVisible(); // the "⇒ id:" task line
  await expect.poll(() => events(ws).some((e) => e.type === 'routed' && e.from === id && e.to === 'arbiter' && (e.text as string).startsWith(`[agent ${id} finished`))).toBe(true);
  await expect(link('report').first()).toBeVisible(); // "[agent id finished]" and the "⇐ id:" prefix of the report line
  await expect(page.locator('#log a.agent-link').filter({ hasText: ghost })).toHaveCount(0); // a look-alike id stays text
  await expect(page.locator('#log img, #log script')).toHaveCount(0); // the payload in the report body is inert
  await link('outgoing').click();
  expect(await page.evaluate(() => (window as any).selected)).toBe(id); // the agent's chat is open, as with a node click
  await expect(page.locator('#dinput')).toHaveAttribute('placeholder', /Works for Jarvis/);
  await expect(page.locator('#log')).toContainText(payload); // the agent's own say line, still inert
  await expect(page.locator('#log img, #log script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pwn)).toBeUndefined();
  await page.evaluate(() => (window as any).select('arbiter')); // back on Jarvis, to activate a link with the keyboard alone
  await link('report').first().focus();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => (window as any).selected)).toBe(id);
  await page.evaluate(() => (window as any).select('arbiter'));
  await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message: `in code: \`${id}\`` })}`);
  await expect(page.locator('#log .outgoing code')).toHaveText(id); // an id inside a code span stays verbatim text
  await expect(page.locator('#log code a.agent-link')).toHaveCount(0);
});
