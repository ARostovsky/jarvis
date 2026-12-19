import { test, expect, createWs, uniq, say, events } from '../helpers.ts';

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
  expect(limits).toContain('maxBudgetUsd=75'); // the squad limit 50 plus the 50% SDK backstop
  await say(page, id, 'option maxTurns');
  await expect.poll(() => events(id).some((e) => e.type === 'text' && e.agentId === 'arbiter' && e.text.includes('maxTurns=undefined'))).toBe(true);

  const hit = await run('hit', 'fail error_max_budget_usd');
  expect(hit).toContain('status error]');
  expect(hit).toContain('stopped by the budget limit, maxBudgetUsd $75 = the squad\'s $50 + 50%');
});

test('the server parses the VERDICT of a finished agent', async ({ page }) => {
  const id = await createWs(page, uniq('verdict'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const run = async (name: string, script: string) => {
    expect((await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: script })}`)).ok()).toBe(true);
    await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf(name)?.id)).toBe(true);
    const a = agentOf(name).id;
    return { result: events(id).find((e) => e.type === 'result' && e.agentId === a), report: events(id).find((e) => e.type === 'routed' && e.from === a && e.to === 'arbiter')?.text as string };
  };
  for (const v of ['verified', 'partial', 'failed']) {
    const r = await run(`v-${v}`, `say VERDICT: ${v}\nsay all done`);
    expect(r.result.verdict).toBe(v);
    expect(r.report).toContain(`[server: parsed VERDICT ${v}]`);
  }
  const none = await run('v-none', 'say all done');
  expect(none.result.verdict).toBe('none');
  expect(none.report).toMatch(/^\[agent \S+ finished, status idle\]\nall done$/); // nothing else changes
});
