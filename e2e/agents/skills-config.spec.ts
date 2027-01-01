// The skills allow-list end to end (the approved skills-arch plan, options c+a): a server of its own
// with a fixture CLI config dir (CLAUDE_CONFIG_DIR: one installed plugin with two skills, user
// skills with a plain, a folded block-scalar and a missing description), so the catalog, the Skills
// tab of the squad dialog and the per-role session options are
// deterministic on any machine. The catalog also lists the repo's own jarvis-skills plugin (it is not
// an installed plugin, so the fixture dir cannot hide it; the names come from the plugin's folders).
// The squad names an explicit skills set (fakeplug:alpha and gamma: present = explicit, the older
// meaning); the coder role narrows to fakeplug:alpha; the reviewer names a skill the squad does not
// attach (never loads); the searcher and the logist get the effective set; the arbiter keeps its
// jarvis-skills plus the effective set; the Skills tab toggles into the file.
import { spawn as spawnProc, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, uniq, tmp } from '../helpers.ts';
import { PORT as MAIN_PORT } from '../../playwright.config.ts';
import { writeSquadsFile } from '../write-squads-file.ts';

const PORT = MAIN_PORT + 1250;
const URL = `http://127.0.0.1:${PORT}`;
const data = tmp('skillsarch');
const config = tmp('skillsarchcfg');
const claude = tmp('skillsarchclaude');

// The fixture CLI config: installed_plugins.json names one plugin; its manifest names it fakeplug; it
// ships two skills; the user skills folder ships one. The server catalog and the sessions read this dir.
const plug = join(claude, 'plug');
mkdirSync(join(plug, '.claude-plugin'), { recursive: true });
writeFileSync(join(plug, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'fakeplug' }));
const skill = (dir: string, name: string, desc: string) => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nbody\n`); };
skill(join(plug, 'skills'), 'alpha', 'the alpha skill');
skill(join(plug, 'skills'), 'beta', 'the beta skill');
mkdirSync(join(claude, 'plugins'), { recursive: true });
writeFileSync(join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'fakeplug@fp': [{ installPath: plug }] } }));
skill(join(claude, 'skills'), 'gamma', 'a user skill');
// a folded YAML block-scalar description (the caveman/ponytail style, long enough to wrap in the
// dialog) and a skill with no description line at all, for the Skills tab row pins below
const deltaDesc = 'a folded user skill description that spans two source lines and runs long enough that the Skills tab row has to wrap it over more than one display line instead of clipping it mid-glyph, however wide the squad edit dialog opens, so the wrap pin below never depends on the dialog width';
mkdirSync(join(claude, 'skills', 'delta'), { recursive: true });
const deltaHalf = deltaDesc.indexOf(' more');
writeFileSync(join(claude, 'skills', 'delta', 'SKILL.md'), `---\nname: delta\ndescription: >\n  ${deltaDesc.slice(0, deltaHalf)}\n  ${deltaDesc.slice(deltaHalf + 1)}\n---\nbody\n`);
mkdirSync(join(claude, 'skills', 'epsilon'), { recursive: true });
writeFileSync(join(claude, 'skills', 'epsilon', 'SKILL.md'), '---\nname: epsilon\n---\nbody\n');

writeSquadsFile(data, {
  plugins: ['fakeplug@fp'], // the store-level plugin list: its skills are the attachable catalog
  squads: [{
    id: 'default', name: 'Default', skills: ['fakeplug:alpha', 'gamma'],
    logists: [{ id: 'gitops', description: 'the git logist', model: 'haiku', effort: 'low' }],
    roles: [
      { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
      { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder', skills: ['fakeplug:alpha'] },
      { id: 'reviewer', description: 'reviews code', model: 'opus', effort: 'high', base: 'reviewer', skills: ['ghost:gone'] },
    ],
  }],
});

// The arbiter's own skills, plugin-qualified, derived from the repo plugin folders exactly like the
// server derives ARBITER_SKILLS (prompts.test.ts pins them), so the spec never rots on a new skill.
const jsSkillsDir = join(import.meta.dirname, '..', '..', 'plugins', 'jarvis-skills', 'skills');
const JARVIS_SKILLS = readdirSync(jsSkillsDir).filter((n) => existsSync(join(jsSkillsDir, n, 'SKILL.md'))).sort().map((n) => `jarvis-skills:${n}`);

let server: ChildProcess | undefined;
// serial: the UI test edits the shared squads file; the session test reads the state it shipped with
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: URL });
test.beforeAll(async () => {
  server = spawnProc(process.execPath, ['src/server/server.ts'], {
    env: { ...process.env, PORT: String(PORT), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config, CLAUDE_CONFIG_DIR: claude, JARVIS_FAKE_SDK: join(import.meta.dirname, '..', 'fake-sdk.ts') },
    stdio: 'ignore',
  });
  await expect.poll(() => fetch(`${URL}/api/workspaces`).then((r) => r.ok, () => false), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; } });

const post = (page: any, path: string, body: object) => page.request.post(path, { headers: { origin: URL }, data: body });
const say = (page: any, ws: string, ...lines: string[]) => post(page, '/api/say', { ws, text: lines.join('\n') });
const newWs = async (page: any, name: string) => (await post(page, '/api/workspaces', { name })).json().then((r: any) => r.id) as Promise<string>;
const events = (ws: string): any[] => readFileSync(join(data, 'jarvis', 'workspaces', ws, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
const texts = (ws: string, agentId: string) => events(ws).filter((e) => e.type === 'text' && e.agentId === agentId).map((e) => e.text as string).join('\n');
const squadsFileText = () => JSON.parse(readFileSync(join(data, 'jarvis', 'squads.json'), 'utf8'));

test('GET /api/squads carries the catalog: the repo jarvis-skills plugin first, the plugin skills plugin-qualified, the user skills bare', async ({ page }) => {
  const store = await (await page.request.get('/api/squads')).json();
  expect(store.skillsCatalog.map((s: any) => s.name)).toEqual([...JARVIS_SKILLS, 'fakeplug:alpha', 'fakeplug:beta', 'delta', 'epsilon', 'gamma']);
  const js = store.skillsCatalog.filter((s: any) => s.source === 'jarvis-skills');
  expect(js.length).toBe(JARVIS_SKILLS.length);
  expect(js.every((s: any) => typeof s.description === 'string' && s.description.length > 0)).toBe(true);
  expect(store.skillsCatalog.filter((s: any) => s.source !== 'jarvis-skills')).toEqual([
    { name: 'fakeplug:alpha', source: 'fakeplug@fp', description: 'the alpha skill' },
    { name: 'fakeplug:beta', source: 'fakeplug@fp', description: 'the beta skill' },
    // the user skills folder lists in readdirSync order (alphabetical): delta, epsilon, gamma
    {
      name: 'delta', source: 'user skills',
      description: deltaDesc,
    },
    { name: 'epsilon', source: 'user skills', description: '' },
    { name: 'gamma', source: 'user skills', description: 'a user skill' },
  ]);
});

test('the session skills option per role: the arbiter unions the jarvis-skills, a role narrows within the attached set, a logist gets none', async ({ page }) => {
  const ws = await newWs(page, uniq('skillsarch'));
  await say(page, ws, 'option skills', 'option plugins');
  // the fake SDK answers each option line as its own text event, so both lines must be in before either parses
  await expect.poll(() => {
    const t = texts(ws, 'arbiter');
    return t.includes('skills=') && t.includes('plugins=');
  }).toBe(true);
  const arbiter = JSON.parse(texts(ws, 'arbiter').split('\n').find((l) => l.startsWith('skills='))!.slice('skills='.length));
  expect([...arbiter].sort()).toEqual([...new Set([...JARVIS_SKILLS, 'fakeplug:alpha', 'gamma'])].sort());
  // the user skills folder rides as a local plugin (skills.ts), so the bare name gamma resolves; the repo plugin stays arbiter-only
  const arbPlugins = JSON.parse(texts(ws, 'arbiter').split('\n').find((l) => l.startsWith('plugins='))!.slice('plugins='.length));
  expect(arbPlugins.some((p: { path: string }) => /user-skills-plugin$/.test(p.path))).toBe(true);
  expect(arbPlugins.some((p: { path: string }) => /plugins\/jarvis-skills$/.test(p.path))).toBe(true);

  const spawnUnder = (role: string) => say(page, ws, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: role, task: 'option skills\noption plugins', role })}`);
  const skillsOf = async (role: string) => {
    await spawnUnder(role);
    const id = () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === role)?.agent?.id;
    await expect.poll(() => id()).toBeTruthy();
    // both option lines arrive as separate events; wait for both, the coder plugins parse below needs them
    await expect.poll(() => {
      const t = texts(ws, id()!);
      return t.match(/skills=\[.*\]/)?.[0] && t.match(/plugins=\[.*\]/)?.[0];
    }).toBeTruthy();
    return JSON.parse(texts(ws, id()!).match(/skills=(\[[^\n]*)/)![1]);
  };
  expect(await skillsOf('coder')).toEqual(['fakeplug:alpha']); // the role's own set, within the attached list
  expect(await skillsOf('searcher')).toEqual(['fakeplug:alpha', 'gamma']); // no own set: the attached list
  expect(await skillsOf('reviewer')).toEqual([]); // a name the squad does not attach never loads
  const coderId = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'coder')!.agent.id;
  const coderPlugins = JSON.parse(texts(ws, coderId).match(/plugins=(\[[^\n]*)/)![0].slice('plugins='.length));
  expect(coderPlugins.some((p: { path: string }) => /user-skills-plugin$/.test(p.path))).toBe(true); // every session loads the user-skills wrapper
  expect(coderPlugins.some((p: { path: string }) => /plugins\/jarvis-skills$/.test(p.path))).toBe(false); // the repo plugin stays arbiter-only

  await say(page, ws, `tool mcp__jarvis__send_to_agent ${JSON.stringify({ id: 'gitops', message: 'option skills' })}`);
  await expect.poll(() => texts(ws, 'gitops').match(/skills=(\[[^\n]*)/)?.[1]).toBeTruthy();
  expect(JSON.parse(texts(ws, 'gitops').match(/skills=(\[[^\n]*)/)![1])).toEqual(['fakeplug:alpha', 'gamma']); // a logist runs with the squad's effective set
});

test('the Skills tab sits between Logists and Tools, groups the catalog by source, and the group master switch saves into squads.json', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await page.locator('#squads').locator('.sq-row', { hasText: 'Default' }).getByRole('button', { name: 'EDIT' }).click();
  const edit = page.locator('#squadEdit');
  const tabNames = await edit.getByRole('tab').allInnerTexts();
  expect(tabNames).toEqual(['General', 'Roles', 'Logists', 'Skills', 'Tools']);
  await edit.getByRole('tab', { name: 'Skills' }).click();
  const row = (name: string) => edit.locator('.se-skill', { hasText: name });
  const heads = edit.locator('.se-skill-grp');
  await expect(heads).toHaveCount(3); // jarvis-skills, the plugin group, user skills
  await expect(heads.nth(0)).toContainText('jarvis-skills (arbiter, always on)');
  await expect(heads.nth(1)).toContainText('fakeplug');
  await expect(heads.nth(2)).toContainText('user skills');
  // collapsed by default: the heads are the overview, no skill row shows until a group unfolds
  for (const n of ['fakeplug:alpha', 'fakeplug:beta', 'gamma', 'jarvis-skills:pipeline']) await expect(row(n)).toBeHidden();
  await expect(heads.nth(1)).toContainText('folded');
  // Expand all opens every group at once and flips the button
  const allBtn = edit.getByRole('button', { name: 'Expand all' });
  await allBtn.click();
  await expect(row('fakeplug:alpha')).toBeVisible();
  await expect(row('gamma')).toBeVisible();
  await expect(row('jarvis-skills:pipeline')).toBeVisible(); // the repo plugin lists too
  await expect(row('jarvis-skills:pipeline').getByRole('switch')).toHaveCount(0); // the house group is read-only: always on for the arbiter
  await expect(heads.nth(0).getByRole('switch')).toHaveCount(0);
  expect(await row('fakeplug:alpha').getByRole('switch').getAttribute('aria-checked')).toBe('true'); // in the explicit set
  expect(await row('gamma').getByRole('switch').getAttribute('aria-checked')).toBe('true');
  expect(await row('fakeplug:beta').getByRole('switch').getAttribute('aria-checked')).toBe('false'); // outside the explicit set
  // independent folds: one head folds only its own group, the others stay open
  await heads.nth(1).click();
  await expect(row('fakeplug:beta')).toBeHidden();
  await expect(row('gamma')).toBeVisible(); // the user skills group keeps its own open state
  expect(await heads.nth(1).getByRole('switch').getAttribute('aria-checked')).toBe('false'); // unchanged by the fold: the master switch says all-on, not open
  await heads.nth(1).click();
  await expect(row('fakeplug:beta')).toBeVisible();
  // Collapse all shuts every group and flips the button back
  await edit.getByRole('button', { name: 'Collapse all' }).click();
  for (const n of ['fakeplug:beta', 'gamma', 'jarvis-skills:pipeline']) await expect(row(n)).toBeHidden();
  await allBtn.click(); // back open for the master-switch pass below
  // the master switch: one click turns the whole plugin on, the file keeps its explicit-set meaning
  await heads.nth(1).getByRole('switch').click();
  await expect(row('fakeplug:beta').getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await edit.getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(edit).not.toBeVisible();
  expect(squadsFileText().squads[0].skills).toEqual(['fakeplug:alpha', 'gamma', 'fakeplug:beta']);
  // the role form carries its own picker: the coder narrows the base set
  await page.locator('#squads').locator('.sq-row', { hasText: 'Default' }).getByRole('button', { name: 'EDIT' }).click();
  await edit.getByRole('tab', { name: 'Roles' }).click();
  await edit.locator('.se-item', { hasText: 'coder' }).getByRole('button', { name: 'EDIT' }).click();
  await expect(edit.getByRole('button', { name: 'Skills', exact: true })).toHaveText('1 skill');
  expect(squadsFileText().squads[0].roles.find((r: any) => r.id === 'coder').skills).toEqual(['fakeplug:alpha']);
});

test('a fresh squad without a skills array is default-all: every switch reads on, an off click writes the central skillsDisabled set', async ({ page }) => {
  await post(page, '/api/squads/create', { name: 'Fresh', roles: [{ id: 'coder', description: 'writes code', model: 'haiku' }] });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await page.locator('#squads').locator('.sq-row', { hasText: 'Fresh' }).getByRole('button', { name: 'EDIT' }).click();
  const edit = page.locator('#squadEdit');
  await edit.getByRole('tab', { name: 'Skills' }).click();
  const row = (name: string) => edit.locator('.se-skill', { hasText: name });
  await expect(row('fakeplug:alpha')).toBeHidden(); // collapsed by default here too
  await edit.getByRole('button', { name: 'Expand all' }).click();
  for (const n of ['fakeplug:alpha', 'fakeplug:beta', 'gamma', 'jarvis-skills:notes']) await expect(row(n)).toBeVisible(); // everything lists
  expect(await row('fakeplug:alpha').getByRole('switch').getAttribute('aria-checked')).toBe('true'); // default-all: on
  expect(await row('gamma').getByRole('switch').getAttribute('aria-checked')).toBe('true');
  await row('gamma').getByRole('switch').click(); // one off: the central write
  await edit.getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(edit).not.toBeVisible();
  const fresh = squadsFileText().squads.find((q: any) => q.name === 'Fresh');
  expect(fresh.skills).toBeUndefined(); // no skills array appeared: the default-all mode is kept
  expect(fresh.skillsDisabled).toEqual(['gamma']); // the off click landed in the central disabled set
});

// The user report: the role editor's Skills dropdown offered the repo's own house-keeping skills
// (the jarvis-skills group), whose MCP tools exist only in arbiter and logist sessions. The dropdown
// hides the group - identified by the catalog's source metadata, the same grouping the Skills tab
// folds by, never a name match - while the Skills tab keeps rendering it read-only, and a checkbox
// touch rebuilds the role set from the offered list only (an explicit array naming a house skill
// still applies server-side, skills.ts).
test('the role form Skills dropdown offers no jarvis-skills entry while the Skills tab keeps the read-only house group', async ({ page }) => {
  await post(page, '/api/squads/create', { name: 'Rolepick', roles: [{ id: 'coder', description: 'writes code', model: 'haiku' }] });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await page.locator('#squads').locator('.sq-row', { hasText: 'Rolepick' }).getByRole('button', { name: 'EDIT' }).click();
  const edit = page.locator('#squadEdit');
  await expect(edit).toBeVisible();
  // the Skills tab still renders the house group, read-only and always on for the arbiter
  await edit.getByRole('tab', { name: 'Skills' }).click();
  const heads = edit.locator('.se-skill-grp');
  await expect(heads).toHaveCount(3);
  await expect(heads.nth(0)).toContainText('jarvis-skills (arbiter, always on)');
  await expect(heads.nth(0).getByRole('switch')).toHaveCount(0);
  // the role form's dropdown: default-all minus the house group, offered alphabetically
  await edit.getByRole('tab', { name: 'Roles' }).click();
  await edit.locator('.se-item', { hasText: 'coder' }).getByRole('button', { name: 'EDIT' }).click();
  await expect(edit.getByRole('button', { name: 'Skills', exact: true })).toHaveText('default');
  await edit.getByRole('button', { name: 'Skills', exact: true }).click();
  const names = await edit.locator('.se-pop-name').evaluateAll((els) => els.map((e) => e.textContent));
  expect(names.filter((n) => n.startsWith('jarvis-skills:')), 'no house-keeping skill offered').toEqual([]);
  expect(names, 'ascending alphabetical order').toEqual([...names].sort());
  expect(names).toEqual(['delta', 'epsilon', 'fakeplug:alpha', 'fakeplug:beta', 'gamma']);
  // a checkbox touch makes the set explicit from the offered list only: no house name can re-enter
  await edit.locator('.se-pop-item', { hasText: 'gamma' }).locator('input').setChecked(false);
  await page.keyboard.press('Escape'); // close the popover, the dialog stays open
  await expect(edit.getByRole('button', { name: 'Skills', exact: true })).toHaveText('4 skills');
  await edit.getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(edit).not.toBeVisible();
  const role = squadsFileText().squads.find((q: any) => q.name === 'Rolepick').roles[0];
  expect(role.skills).toEqual(['delta', 'epsilon', 'fakeplug:alpha', 'fakeplug:beta']);
});

test('the Skills tab rows wrap a long description, keep the switch on the name line, fold a block-scalar description and drop the missing one', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await page.locator('#squads').locator('.sq-row', { hasText: 'Fresh' }).getByRole('button', { name: 'EDIT' }).click();
  const edit = page.locator('#squadEdit');
  await edit.getByRole('tab', { name: 'Skills' }).click();
  await edit.getByRole('button', { name: 'Expand all' }).click();
  const row = (name: string) => edit.locator('.se-skill', { hasText: name });
  // the sourcing hint sits under the list head, generic paths only
  await expect(edit.locator('.se-hint', { hasText: 'skills folder of the Claude CLI config' })).toBeVisible();
  // a block-scalar description folds to its text, never the bare > the old reader showed
  await expect(row('delta')).toContainText('a folded user skill description that spans two source lines');
  await expect(row('delta')).not.toContainText('>');
  // the long description wraps over more than one line instead of clipping mid-glyph
  const dim = await row('delta').locator('.se-dim').boundingBox();
  expect(dim!.height).toBeGreaterThan(20);
  // the switch rides the name's line, not the wrapped row's mid-height
  const sw = await row('delta').getByRole('switch').boundingBox();
  const name = await row('delta').locator('.se-skill-name').boundingBox();
  expect(Math.abs(sw!.y - name!.y)).toBeLessThan(4);
  // a skill with no description renders no dim line at all, no placeholder
  await expect(row('epsilon').locator('.se-dim')).toHaveCount(0);
});

test('the group master switch flips its whole group in one action and follows the rows', async ({ page }) => {
  await post(page, '/api/squads/create', { name: 'Toggle', roles: [{ id: 'coder', description: 'writes code', model: 'haiku' }] });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await page.locator('#squads').locator('.sq-row', { hasText: 'Toggle' }).getByRole('button', { name: 'EDIT' }).click();
  const edit = page.locator('#squadEdit');
  await edit.getByRole('tab', { name: 'Skills' }).click();
  await edit.getByRole('button', { name: 'Expand all' }).click();
  const row = (name: string) => edit.locator('.se-skill', { hasText: name });
  const master = edit.locator('.se-skill-grp', { hasText: 'fakeplug' }).getByRole('switch');
  const alpha = row('fakeplug:alpha').getByRole('switch');
  const beta = row('fakeplug:beta').getByRole('switch');
  const state = () => Promise.all([master, alpha, beta].map((s) => s.getAttribute('aria-checked')));
  expect(await state()).toEqual(['true', 'true', 'true']); // default-all: the group starts fully on
  // one off click disables every member row in the same action, not just the first one
  await master.click();
  expect(await state()).toEqual(['false', 'false', 'false']);
  // one on click brings every member row back and the master shows on again
  await master.click();
  expect(await state()).toEqual(['true', 'true', 'true']);
  // a single row off drags the master to off, and the row back on restores it
  await beta.click();
  expect(await state()).toEqual(['false', 'true', 'false']);
  await beta.click();
  expect(await state()).toEqual(['true', 'true', 'true']);
});

test('the group head switch centers on its row: the head switch is the direct .sw child the centering rule names', async ({ page }) => {
  // the structural pin, not pixels: the rule exists in the served CSS and the head switch is the
  // direct .sw child of the group head it scopes over (the house group carries no switch)
  const css = readFileSync(join(import.meta.dirname, '..', '..', 'public', 'css', 'squads.css'), 'utf8');
  expect(css).toMatch(/#squadEdit \.se-skill-grp > \.sw\s*\{[^}]*align-self:\s*center/);
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Squads…' }).click();
  await page.locator('#squads').locator('.sq-row', { hasText: 'Toggle' }).getByRole('button', { name: 'EDIT' }).click();
  const edit = page.locator('#squadEdit');
  await edit.getByRole('tab', { name: 'Skills' }).click();
  await expect(edit.locator('.se-skill-grp > .sw')).toHaveCount(2); // the fakeplug and user skills heads; jarvis-skills is switchless
});
