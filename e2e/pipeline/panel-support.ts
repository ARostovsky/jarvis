import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, events, say, tmp, uniq, type Page } from '../helpers.ts';

// Shared by the pipeline panel spec, the columns spec and scripts/panel-shots.spec.ts.
export const tool = (name: string, input: object) => `tool mcp__jarvis__${name} ${JSON.stringify(input)}`;
export const specFile = (name: string, text: string) => { const f = join(tmp('pipepanel'), `${name}.yaml`); writeFileSync(f, text); return f; };
// Runs one tool through the fake SDK as the arbiter and returns its result text (a marker line ends the script).
export const caller = (page: Page, ws: string) => async (name: string, input: object) => {
  const mark = uniq('mk');
  await say(page, ws, tool(name, input), 'result', `say ${mark}`);
  const texts = () => events(ws).filter((e) => e.type === 'text' && e.agentId === 'arbiter').map((e) => e.text as string);
  await expect.poll(() => texts().includes(mark)).toBe(true);
  return texts()[texts().indexOf(mark) - 1];
};
export const agentOf = (ws: string, item: string) => ([...events(ws)].reverse().find((e) => (e.type === 'pipeline_moved' && e.item === item && e.agent) || (e.type === 'pipeline_item_added' && e.item.id === item))?.agent) as string;
export const block = (page: Page, pid: string) => page.locator(`#panels section.pn[data-panel="pipeline:${pid}"]`);
export const line = (page: Page, pid: string, item: string) => block(page, pid).locator(`li.pi[data-item="${item}"]`);

// A ticket-style pipeline: a list source and agent steps only.
export const TIX = `pipeline: tix
<<<<<<< /tmp/xm.ours
version: 1
source: {kind: list, items: [{id: t1, title: Fix login, link: "https://tracker.test/t1"}, {id: t2, title: Add export}, {id: t3, title: Rename the settings page so users find it}, {id: t4, title: Update docs}]}
=======
version: 2
source: {kind: list, items: [{id: t1, title: Fix login, link: "https://tracker.test/t1"}, {id: t2, title: Add export}, {id: t3, title: Rename the settings page so users find it}, {id: t4, title: Update docs for t4}]}
>>>>>>> /tmp/xm.theirs
goal: {done: 4}
pool: 4
start: a
steps:
  a:
    agent: {name: coder}
    workdir: none
    prompt: say working on {{item.id}}
    on: {verified: done, partial: a, failed: escalate}
`;
