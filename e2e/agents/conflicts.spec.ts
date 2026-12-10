import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, uniq, tmp, say, events } from '../helpers.ts';

test('Jarvis is told once when two agents commit conflicting changes, and not for clean ones', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q');
  writeFileSync(join(repo, 'f.txt'), 'one\ntwo\nthree\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const id = await createWs(page, uniq('conflict'), { project: repo });
  const commit = (file: string, text: string) => `bash printf '${text}' > ${file} && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm ${file}`;
  const spawn = (name: string, task: string) => say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`);
  const told = () => events(id).filter((e) => e.type === 'routed' && e.to === 'arbiter' && String(e.text).startsWith('[merge conflict ahead]'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;

  expect((await spawn('clean', `${commit('other.txt', 'x\\n')}\nsay clean done`)).ok()).toBe(true);
  await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf('clean')?.id)).toBe(true);
  expect(told()).toHaveLength(0);

  expect((await spawn('left', `${commit('f.txt', 'one\\nLEFT\\nthree\\n')}\nsay left done`)).ok()).toBe(true);
  await expect.poll(() => events(id).some((e) => e.type === 'result' && e.agentId === agentOf('left')?.id)).toBe(true);
  expect(told()).toHaveLength(0); // nobody to conflict with yet
  expect((await spawn('right', `${commit('f.txt', 'one\\nRIGHT\\nthree\\n')}\nsay right done`)).ok()).toBe(true);
  await expect.poll(() => told().length).toBe(1);
  const text = told()[0].text as string;
  expect(text).toContain(`jarvis/${agentOf('left').id}`);
  expect(text).toContain(`jarvis/${agentOf('right').id}`);
  expect(text).toContain('f.txt');
  expect(text).not.toContain('other.txt');

  // A new commit that leaves the same conflict is not told again.
  const results = () => events(id).filter((e) => e.type === 'result' && e.agentId === agentOf('right').id).length;
  const before = results();
  expect((await say(page, id, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: agentOf('right').id, message: `${commit('g.txt', 'g\\n')}\nsay right again` })}`)).ok()).toBe(true);
  await expect.poll(results).toBe(before + 1);
  expect(g('log', '-1', '--format=%s', `jarvis/${agentOf('right').id}`)).toBe('g.txt'); // the tip moved, so the check ran
  expect(told()).toHaveLength(1);
});

test('a read-only agent is not told about conflicts caused by a moved base; one with its own conflicting change is', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'f.txt'), 'one\ntwo\nthree\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  const init = g('rev-parse', 'HEAD');
  // Local main has an unpushed commit and origin/main moved on from init: the base is origin/main and any branch cut from local main is "ahead" of it.
  writeFileSync(join(repo, 'f.txt'), 'one\nLOCAL\nthree\n');
  g('commit', '-qam', 'local');
  g('checkout', '-q', '--detach', init);
  writeFileSync(join(repo, 'f.txt'), 'one\nREMOTE\nthree\n');
  g('commit', '-qam', 'remote moves');
  g('update-ref', 'refs/remotes/origin/main', 'HEAD');
  g('checkout', '-q', 'main');
  const id = await createWs(page, uniq('conflict-ro'), { project: repo });
  const spawn = (name: string, task: string) => say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task })}`);
  const told = () => events(id).filter((e) => e.type === 'routed' && e.to === 'arbiter' && String(e.text).startsWith('[merge conflict ahead]'));
  const agentOf = (name: string) => events(id).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent;
  const done = (name: string) => events(id).some((e) => e.type === 'result' && e.agentId === agentOf(name)?.id);

  expect((await spawn('reader', 'say read only')).ok()).toBe(true);
  await expect.poll(() => done('reader')).toBe(true);
  expect(told()).toHaveLength(0);

  const edit = `bash printf 'one\\nMINE\\nthree\\n' > f.txt && git -c user.name=t -c user.email=t@t add -A && git -c user.name=t -c user.email=t@t commit -qm mine`;
  expect((await spawn('writer', `${edit}\nsay written`)).ok()).toBe(true);
  await expect.poll(() => told().length).toBe(1);
  expect(told()[0].text).toContain(`jarvis/${agentOf('writer').id}`);
  expect(told()[0].text).not.toContain(`jarvis/${agentOf('reader').id}`);
});
