// Every SKILL.md the arbiter or a builder agent reads must open with valid frontmatter, or the harness drops the skill.
// Below: the session skills allow-list (src/agents/skills.ts): the arbiter's list derives from the repo
// plugin's folders, the catalog enumerates that same repo plugin, the store's enabled plugins plus the
// user skills folder of the CLI config dir, and a role's effective set follows the squad's attached
// skills unless it defines its own set, always within them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = join(import.meta.dirname, '..', '..');

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'jarvis-skills-test-'));
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'jarvis-skills-cfg-'));
process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'jarvis-skills-claude-'));

// A fixture CLI config: one installed plugin (with two real skill folders and one folder without a
// SKILL.md, which must not list) and one user skill, so the catalog test reads no real home.
const plug = join(process.env.CLAUDE_CONFIG_DIR, 'plug');
mkdirSync(join(plug, '.claude-plugin'), { recursive: true });
writeFileSync(join(plug, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'fakeplug' }));
const skill = (dir: string, name: string, desc: string) => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nbody\n`); };
skill(join(plug, 'skills'), 'alpha', 'the alpha skill');
skill(join(plug, 'skills'), 'beta', 'the beta skill');
mkdirSync(join(plug, 'skills', 'not-a-skill'), { recursive: true }); // a folder without SKILL.md: not a skill
mkdirSync(join(process.env.CLAUDE_CONFIG_DIR, 'plugins'), { recursive: true });
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'fakeplug@fp': [{ installPath: plug }] } }));
skill(join(process.env.CLAUDE_CONFIG_DIR, 'skills'), 'gamma', 'a user skill');
// a folded YAML block-scalar description (caveman/ponytail style) and a skill with no description line
mkdirSync(join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'delta'), { recursive: true });
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'delta', 'SKILL.md'), '---\nname: delta\ndescription: >\n  a folded user skill description\n  spanning two source lines\n---\nbody\n');
mkdirSync(join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'epsilon'), { recursive: true });
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'epsilon', 'SKILL.md'), '---\nname: epsilon\n---\nbody\n');

const { ARBITER_SKILLS, USER_SKILLS_PLUGIN, skillsCatalog, roleSkills, arbiterSkills, attachedSkills } = await import('../../src/agents/skills.ts');
const squadOf = (skills?: string[], skillsDisabled?: string[]) => ({ id: 'a', name: 'A', roles: [], ...(skills ? { skills } : {}), ...(skillsDisabled ? { skillsDisabled } : {}) });

test('the catalog lists the repo jarvis-skills plugin, the store plugins skills (plugin-qualified) and the user skills, and skips the rest', () => {
  const fixture = [
    { name: 'fakeplug:alpha', source: 'fakeplug@fp', description: 'the alpha skill' },
    { name: 'fakeplug:beta', source: 'fakeplug@fp', description: 'the beta skill' },
    // the user skills folder lists in readdirSync order (alphabetical): delta, epsilon, gamma
    { name: 'delta', source: 'user skills', description: 'a folded user skill description spanning two source lines' },
    { name: 'epsilon', source: 'user skills', description: '' },
    { name: 'gamma', source: 'user skills', description: 'a user skill' },
  ];
  const cat = skillsCatalog(['fakeplug@fp']);
  assert.deepEqual(cat.filter((e) => e.source === 'jarvis-skills').map((e) => e.name), ARBITER_SKILLS, 'the repo plugin lists first, plugin-qualified');
  assert.ok(cat.filter((e) => e.source === 'jarvis-skills').every((e) => e.description), 'every repo plugin row carries its description');
  assert.deepEqual(cat.filter((e) => e.source !== 'jarvis-skills'), fixture);
  assert.equal(skillsCatalog(['ghost@nowhere']).find((e) => e.name === 'delta')?.description, 'a folded user skill description spanning two source lines', 'a block-scalar description folds, never the bare >');
  assert.deepEqual(skillsCatalog(['ghost@nowhere']).filter((e) => e.source !== 'jarvis-skills'), fixture.slice(2)); // an unknown plugin id adds nothing
  assert.deepEqual(skillsCatalog(), skillsCatalog(['ghost@nowhere'])); // no plugins: the repo plugin and user skills only
});

// The user skills folder rides as a session source: the CLI autoloads it only through the 'user'
// settings source (off for sessions), so a manifest-plus-symlink local plugin wraps the folder and
// the bare allow-list names (verified against the real CLI, see skills.ts) resolve in sessions.
test('the user skills folder rides as a local plugin with a live skills symlink', () => {
  assert.ok(USER_SKILLS_PLUGIN, 'the fixture config ships the user skill gamma');
  assert.equal(USER_SKILLS_PLUGIN.type, 'local');
  assert.equal(JSON.parse(readFileSync(join(USER_SKILLS_PLUGIN.path, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'user-skills');
  assert.equal(realpathSync(join(USER_SKILLS_PLUGIN.path, 'skills')), realpathSync(join(process.env.CLAUDE_CONFIG_DIR!, 'skills')));
});

// Default-all (the fresh-start parity with terminal Claude Code): an absent skills field means every
// catalog skill, skillsDisabled is the central off-switch, a role's own set is the exception that
// wins over it but stays within an explicit squad set (the older meaning).
test('default-all: an absent skills field loads every catalog skill, the central disabled set subtracts, a role set is the exception', () => {
  const all = [...ARBITER_SKILLS, 'fakeplug:alpha', 'gamma', 'zz'];
  assert.deepEqual(attachedSkills(squadOf(), all), all, 'absent skills field = the default-on set');
  assert.deepEqual(attachedSkills(squadOf(undefined, ['gamma']), all), all.filter((n) => n !== 'gamma'), 'the central disabled set subtracts');
  const on = all.filter((n) => n !== 'gamma');
  assert.deepEqual(roleSkills(squadOf(undefined, ['gamma']), { id: 'r', description: 'd', model: 'm' }, all), on, 'a role without its own set follows the effective list');
  assert.deepEqual(roleSkills(squadOf(undefined, ['gamma']), { id: 'r', description: 'd', model: 'm', skills: ['gamma'] }, all), ['gamma'], 'a role set wins over the central disabled set');
  assert.deepEqual(arbiterSkills(squadOf(undefined, ['gamma']), all), [...new Set([...ARBITER_SKILLS, ...on])], 'the arbiter unions its jarvis-skills with the effective set, deduped');
  assert.deepEqual(attachedSkills(squadOf()), skillsCatalog().map((s) => s.name), 'no default-on set passed: the no-plugins catalog applies');
});

test('a role follows the squad skills unless it defines its own set, always within them', () => {
  const squad = squadOf(['fakeplug:alpha', 'gamma']);
  assert.deepEqual(roleSkills(squad, undefined), ['fakeplug:alpha', 'gamma']); // no own set: the attached list
  assert.deepEqual(roleSkills(squad, { id: 'r', description: 'd', model: 'm', skills: ['fakeplug:alpha'] }), ['fakeplug:alpha']);
  assert.deepEqual(roleSkills(squad, { id: 'r', description: 'd', model: 'm', skills: ['fakeplug:alpha', 'ghost:skill'] }), ['fakeplug:alpha'], 'a name the squad does not attach never loads');
  assert.deepEqual(roleSkills(squadOf(), { id: 'r', description: 'd', model: 'm', skills: ['x'] }), [], 'a name not in the default-on catalog never loads');
});

test('the arbiter keeps its jarvis-skills plus the squad skills, deduped; its list derives from the plugin folders', () => {
  assert.ok(ARBITER_SKILLS.length >= 5, 'the repo plugin ships its skills');
  assert.deepEqual([...new Set(ARBITER_SKILLS)].sort(), [...ARBITER_SKILLS], 'sorted and deduped');
  const folders = readdirSync(join(base, 'plugins', 'jarvis-skills', 'skills')).filter((n) => existsSync(join(base, 'plugins', 'jarvis-skills', 'skills', n, 'SKILL.md'))).sort();
  assert.deepEqual(ARBITER_SKILLS, folders.map((n) => `jarvis-skills:${n}`));
  const squad = squadOf(['fakeplug:alpha', 'jarvis-skills:memory']);
  assert.deepEqual(arbiterSkills(squad), [...ARBITER_SKILLS, 'fakeplug:alpha'], 'the squad set joins the built-ins, deduped');
  assert.deepEqual(attachedSkills(squad), ['fakeplug:alpha', 'jarvis-skills:memory']);
});
const skills = join(base, 'plugins', 'jarvis-skills', 'skills');
const files = [...['runner-source', 'metric-collector', 'pipelines'].map((d) => join(base, 'templates', d, 'SKILL.md')), ...readdirSync(skills).map((n) => join(skills, n, 'SKILL.md'))];

test('every SKILL.md has frontmatter on line 1 with a name and a YAML-safe description', () => {
  assert.ok(files.length >= 6);
  for (const f of files) {
    assert.ok(existsSync(f), `${f}: a skill folder needs a SKILL.md`);
    const m = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(f, 'utf8'));
    assert.ok(m, `${f}: frontmatter must start at line 1 and close with ---`);
    const name = /^name: (.+)$/m.exec(m[1])?.[1];
    const desc = /^description: (.+)$/m.exec(m[1])?.[1];
    assert.ok(name && desc, `${f}: name and description`);
    if (f.startsWith(skills)) assert.equal(name, f.split('/').at(-2), `${f}: name equals its folder`);
    const q = desc[0];
    if (q === "'" || q === '"') {
      assert.ok(desc.length > 1 && desc.endsWith(q), `${f}: the quoted description must close with ${q}`);
      if (q === "'") assert.ok(!/(?<!')'(?!')/.test(desc.slice(1, -1)), `${f}: a single quote inside a '...' description must be doubled`);
    } else assert.ok(!/: | #/.test(desc) && !/^[\[{*&!|>%@`]/.test(desc), `${f}: an unquoted description must not contain ": " or " #" or start with an indicator character, quote it`);
  }
});

// The runner skills stay short and point at the schema and `runner-check` instead of copying the field rules.
test('runner skills: at most 60 lines, name schema.json and runner-check, no table, no list of the manifest fields', async () => {
  const { propertyNames } = await import('../../src/runners/runner-schema.ts');
  const names = propertyNames('manifest');
  assert.ok(names.length > 15);
  for (const f of [join(base, 'templates', 'runner-source', 'SKILL.md'), join(skills, 'runner-offer', 'SKILL.md')]) {
    const t = readFileSync(f, 'utf8');
    assert.ok(t.split('\n').length <= 61 && t.endsWith('\n'), `${f}: at most 60 lines`);
    assert.doesNotMatch(t, /^\s*\|.*\|\s*$/m, `${f}: no Markdown table`);
    const hit = names.filter((n) => new RegExp(`\\b${n}\\b`).test(t));
    assert.ok(hit.length < 6, `${f}: ${hit.length} manifest property names (${hit.join(', ')}); name the schema instead of listing fields`);
  }
  const src = readFileSync(join(base, 'templates', 'runner-source', 'SKILL.md'), 'utf8'), offer = readFileSync(join(skills, 'runner-offer', 'SKILL.md'), 'utf8');
  for (const t of [src, offer]) assert.ok(t.includes('schema.json') && t.includes('runner-check'));
});

// Same shape for the metric collector skills: they point at schema.json and metric-collector-check instead of copying the field rules.
test('metric collector skills: at most 60 lines, name schema.json and metric-collector-check, no table, no list of the manifest fields', async () => {
  const { propertyNames } = await import('../../src/runners/runner-schema.ts');
  const names = propertyNames('collector-manifest');
  assert.ok(names.length > 9);
  for (const f of [join(base, 'templates', 'metric-collector', 'SKILL.md'), join(skills, 'metric-collector-offer', 'SKILL.md')]) {
    const t = readFileSync(f, 'utf8');
    assert.ok(t.split('\n').length <= 61 && t.endsWith('\n'), `${f}: at most 60 lines`);
    assert.doesNotMatch(t, /^\s*\|.*\|\s*$/m, `${f}: no Markdown table`);
    const hit = names.filter((n) => new RegExp(`\\b${n}\\b`).test(t));
    assert.ok(hit.length < 6, `${f}: ${hit.length} manifest property names (${hit.join(', ')}); name the schema instead of listing fields`);
    assert.ok(t.includes('schema.json') && t.includes('metric-collector-check'), `${f}: names schema.json and metric-collector-check`);
  }
});
