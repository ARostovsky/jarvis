import { test, expect, createWs, open, uniq, say, events } from '../helpers.ts';

// The arbiter gets the jarvis-skills plugin and the Skill tool; a plain agent gets neither.
test('only the arbiter loads the jarvis-skills plugin and the Skill tool', async ({ page }) => {
  const name = uniq('skills');
  const id = await createWs(page, name);
  await open(page, name);
  const texts = (agentId: string, re: RegExp) => events(id).filter((e) => e.type === 'text' && e.agentId === agentId && re.test(e.text)).map((e) => e.text as string);
  const task = JSON.stringify({ name: 'helper', task: 'option plugins\noption allowedTools' });
  expect((await say(page, id, 'option plugins', 'option allowedTools', `tool mcp__jarvis__spawn_agent ${task}`)).ok()).toBe(true);
  await expect.poll(() => texts('arbiter', /^allowedTools=/).length).toBe(1);
  await expect.poll(() => events(id).some((e) => e.type === 'spawned' && e.agent.name === 'helper')).toBe(true);
  const helper = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper').agent.id;
  await expect.poll(() => texts(helper, /^allowedTools=/).length).toBe(1);

  const arbiterPlugins = JSON.parse(texts('arbiter', /^plugins=/)[0].slice('plugins='.length));
  expect(arbiterPlugins.some((p: { path: string }) => /plugins\/jarvis-skills$/.test(p.path))).toBe(true);
  expect(JSON.parse(texts('arbiter', /^allowedTools=/)[0].slice('allowedTools='.length))).toContain('Skill');

  const helperPlugins = texts(helper, /^plugins=/)[0].slice('plugins='.length);
  expect(helperPlugins).not.toContain('jarvis-skills');
  expect(JSON.parse(texts(helper, /^allowedTools=/)[0].slice('allowedTools='.length))).not.toContain('Skill');
});
