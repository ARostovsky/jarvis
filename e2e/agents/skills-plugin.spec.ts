import { test, expect, createWs, open, uniq, say, events } from '../helpers.ts';

// The arbiter gets the jarvis-skills plugin; a plain agent does not. The skills allow-list is
// default-all on a fresh squad (the example file carries no skills fields): every catalog skill
// loads into every session, so the helper's set equals the arbiter's set - the repo plugin's six
// (deterministic in any checkout) plus whatever user skills the ambient CLI config dir ships.
test('only the arbiter loads the jarvis-skills plugin; a fresh squad is default-all, the helper gets the same skills as the arbiter', async ({ page }) => {
  const name = uniq('skills');
  const id = await createWs(page, name);
  await open(page, name);
  const texts = (agentId: string, re: RegExp) => events(id).filter((e) => e.type === 'text' && e.agentId === agentId && re.test(e.text)).map((e) => e.text as string);
  const task = JSON.stringify({ name: 'helper', task: 'option skills\noption plugins\noption allowedTools' });
  expect((await say(page, id, 'option skills', 'option plugins', 'option allowedTools', `tool mcp__jarvis__spawn_agent ${task}`)).ok()).toBe(true);
  await expect.poll(() => texts('arbiter', /^allowedTools=/).length).toBe(1);
  await expect.poll(() => texts('arbiter', /^skills=/).length).toBe(1);
  await expect.poll(() => events(id).some((e) => e.type === 'spawned' && e.agent.name === 'helper')).toBe(true);
  const helper = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper').agent.id;
  await expect.poll(() => texts(helper, /^allowedTools=/).length).toBe(1);

  const arbiterPlugins = JSON.parse(texts('arbiter', /^plugins=/)[0].slice('plugins='.length));
  expect(arbiterPlugins.some((p: { path: string }) => /plugins\/jarvis-skills$/.test(p.path))).toBe(true);
  expect(JSON.parse(texts('arbiter', /^allowedTools=/)[0].slice('allowedTools='.length))).not.toContain('Skill'); // the skills option replaces the entry
  const arbiterSkills = JSON.parse(texts('arbiter', /^skills=/)[0].slice('skills='.length));
  const helperSkills = JSON.parse(texts(helper, /^skills=/)[0].slice('skills='.length));
  expect([...helperSkills].sort()).toEqual([...arbiterSkills].sort()); // default-all: every session the same set
  for (const s of arbiterSkills.filter((s: string) => s.startsWith('jarvis-skills:')) as string[]) expect(s).toMatch(/^jarvis-skills:[a-z0-9-]+$/);
  expect(arbiterSkills.filter((s: string) => s.startsWith('jarvis-skills:')).length).toBeGreaterThanOrEqual(6); // the repo plugin's six, always in

  const helperPlugins = texts(helper, /^plugins=/)[0].slice('plugins='.length);
  expect(helperPlugins).not.toContain('jarvis-skills');
  expect(JSON.parse(texts(helper, /^allowedTools=/)[0].slice('allowedTools='.length))).not.toContain('Skill');
});
