// The per-member tools allow-list end to end: the squad file names the built-in tools a role's (role.tools)
// or a logist's (logist.agentTools) sessions may use (the SDK `tools` option, which shrinks the session
// prompt to them), the role and logist forms of the squad dialog edit the list as one comma-separated
// field (empty = the full default set, saved as no key), and the save persists it through the API and
// the file. A logist's `tools` field (the MCP field of its form) names MCP servers, a different thing.
// A server of its own with the fake SDK.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { writeSquadsFile } from '../write-squads-file.ts';

const PORT = MAIN_PORT + 1260;
const URL = `http://127.0.0.1:${PORT}`;
const data = tmp('roletools');
const config = tmp('roletoolscfg');

writeSquadsFile(data, {
  squads: [{
    id: 'default', name: 'Default',
    roles: [
      { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
      { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder', tools: ['Read'] },
    ],
    logists: [
      { id: 'narrow-logist', description: 'narrow tools', model: 'haiku', effort: 'low', agentTools: ['Read'] },
      { id: 'broad-logist', description: 'broad tools', model: 'haiku', effort: 'low' },
    ],
  }],
});

let server: ChildProcess | undefined;
// serial: the dialog test rewrites the shared squads file; the session test reads the state it shipped with
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: URL });
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], {
    env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') },
    stdio: 'ignore',
  });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const squadsFileText = () => JSON.parse(readFileSync(join(data, 'jarvis', 'squads.json'), 'utf8'));
const roleInFile = (id: string) => squadsFileText().squads[0].roles.find((r: any) => r.id === id);

test('a role with a tools list runs its sessions on it; a role without keeps the full default set', async ({ page }) => {
  const ws = await post(page, '/api/workspaces', { name: uniq('roletools') }).then((r: any) => r.json()).then((r: any) => r.id);
  await post(page, '/api/say', { ws, text: 'option tools' });
  await expect.poll(() => texts(ws, 'arbiter')).toContain('tools=undefined'); // the arbiter has no such field
  const spawnUnder = (name: string, role: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: 'option tools', role })}` });
  await spawnUnder('narrow', 'coder');
  const narrow = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'narrow')?.agent?.id;
  await expect.poll(() => narrow()).toBeTruthy();
  await expect.poll(() => texts(ws, narrow()!).match(/tools=\[.*\]/)?.[0]).toBeTruthy();
  expect(JSON.parse(texts(ws, narrow()!).match(/tools=(\[[^\n]*)/)![1])).toEqual(['Read']); // the role's list
  await spawnUnder('broad', 'searcher');
  const broad = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'broad')?.agent?.id;
  await expect.poll(() => broad()).toBeTruthy();
  await expect.poll(() => texts(ws, broad()!)).toContain('tools=undefined'); // no list: no tools option at all
});

test('a logist with an agentTools list runs its sessions on it; a logist without keeps the full default set', async ({ page }) => {
  const ws = await post(page, '/api/workspaces', { name: uniq('logisttools') }).then((r: any) => r.json()).then((r: any) => r.id);
  const send = (id: string) => post(page, '/api/say', { ws, text: `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id, message: 'option tools' })}` });
  await send('narrow-logist');
  await expect.poll(() => texts(ws, 'narrow-logist')).toContain('tools=["Read"]'); // the logist's agentTools list
  await send('broad-logist');
  await expect.poll(() => texts(ws, 'broad-logist')).toContain('tools=undefined'); // no list: no tools option at all
});

test('the role form edits the tools list, the save persists it through the API, and empty clears it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  const openEdit = async () => {
    await page.locator('#squads').locator('.sq-row', { hasText: 'Default' }).getByRole('button', { name: 'EDIT' }).click();
    const edit = page.locator('#squadEdit');
    await edit.getByRole('tab', { name: 'Roles' }).click();
    await edit.locator('.se-item', { hasText: 'coder' }).getByRole('button', { name: 'EDIT' }).click();
    return edit;
  };
  let edit = await openEdit();
  const toolsInput = edit.locator('.se-form').getByLabel('Tools');
  await expect(toolsInput).toHaveValue('Read'); // the file's list shows in the field
  await toolsInput.fill('Read, Grep,, Bash ');
  await edit.getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(edit).not.toBeVisible();
  expect(roleInFile('coder').tools).toEqual(['Read', 'Grep', 'Bash']); // trimmed, blanks dropped, saved through the API route
  expect(roleInFile('searcher').tools).toBeUndefined(); // the untouched role keeps no key
  const api = await (await page.request.get('/api/squads')).json();
  expect(api.squads[0].roles.find((r: any) => r.id === 'coder').tools).toEqual(['Read', 'Grep', 'Bash']);
  edit = await openEdit();
  await expect(edit.locator('.se-form').getByLabel('Tools')).toHaveValue('Read, Grep, Bash'); // persists through a reopen
  await edit.locator('.se-form').getByLabel('Tools').fill('');
  await edit.getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(edit).not.toBeVisible();
  expect(roleInFile('coder').tools).toBeUndefined(); // empty = the full default set: no key in the file
  const cleared = await (await page.request.get('/api/squads')).json();
  expect(cleared.squads[0].roles.find((r: any) => r.id === 'coder').tools).toBeUndefined();
});
