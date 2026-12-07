import { test, expect, createWs, uniq, say, events } from './helpers.ts';

test('agents (not Jarvis) get hard turn and budget limits', async ({ page }) => {
  const id = await createWs(page, uniq('limits'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const run = async (name: string, script: string) => {
    expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: script })}`)).ok()).toBe(true);
    await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf(name)?.id)).toBe(true);
    const a = agentOf(name).id;
    return events(id).find((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter')?.text as string;
  };
  const limits = await run('limits', 'option maxTurns\noption maxBudgetUsd');
  expect(limits).toContain('maxTurns=1000');
  expect(limits).toContain('maxBudgetUsd=50');
  await say(page, id, 'option maxTurns');
  await expect.poll(() => events(id).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text.includes('maxTurns=undefined'))).toBe(true);

  const hit = await run('hit', 'fail error_max_budget_usd');
  expect(hit).toContain('status error]');
  expect(hit).toContain('stopped by the budget limit, maxBudgetUsd $50');
});
