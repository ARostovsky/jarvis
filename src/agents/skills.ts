// Skills: the SDK `skills` session option is the only lever that shrinks the per-turn skills listing
// (an allow-list hides unlisted skills from the model and the Skill tool rejects them; files stay
// readable, it is context control, not a sandbox). Jarvis derives the list per session here:
// the arbiter always keeps its jarvis-skills plus the squad's effective set, a role gets its own
// allow-set (the override) or the squad's effective set, a logist gets the effective set. The default
// is every catalog skill on (a squad without a skills field), the central skillsDisabled set turns
// skills off, a role's own set is the exception. The catalog of attachable skills
// (what the Skills tab of the squad dialog lists) enumerates the disk: the repo's own jarvis-skills
// plugin, the skills of the store's enabled plugins and the user skills folder of the CLI config
// dir. The CLI's own built-in skills are not enumerable from here and stay out; with the option
// set they drop by design.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, claudeConfigDir } from './agents-types.ts';
import { REPO_ROOT } from '../runners/runners-wiring.ts';
import { DATA_DIR } from '../server/local-file.ts';
import type { Role, Squad } from './squads.ts';

// The repo plugin dir of the arbiter's own skills, resolved like SKILLS_PLUGIN of agents-prompts.ts but
// without importing it: squads-config -> squads -> agents-prompts -> ... would close a cycle this module
// sits in (prompts.test.ts keeps the two paths in step).
const JARVIS_SKILLS = join(REPO_ROOT, 'plugins', 'jarvis-skills');

// The arbiter's own skills, plugin-qualified, derived from the repo plugin's skill folders at boot so
// an SDK bump or a renamed folder cannot silently leave the arbiter's prompt ordering a rejected skill
// (test/agents/prompts.test.ts pins the prompts against this list).
export const ARBITER_SKILLS: string[] = (() => {
  try {
    return readdirSync(join(JARVIS_SKILLS, 'skills')).filter((n) => existsSync(join(JARVIS_SKILLS, 'skills', n, 'SKILL.md')))
      .sort().map((n) => `jarvis-skills:${n}`);
  } catch { return []; }
})();

// The description of a SKILL.md frontmatter for the catalog rows: the same-line form (quotes
// stripped) or a YAML block scalar (description: > or |, the text on the indented lines below,
// folded to one line), so a skill written the folded way (caveman/ponytail style) does not list
// its bare indicator. A frontmatter without a description line yields the empty string.
const descriptionOf = (file: string): string => {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  const d = /^description: (.+)$/m.exec(fm)?.[1].trim() ?? '';
  if (/^[>|][+-]?\d*$/.test(d)) {
    const lines = fm.split('\n');
    const body: string[] = [];
    for (const l of lines.slice(lines.findIndex((x) => /^description: /.test(x)) + 1)) {
      if (l && !l.startsWith(' ')) break; // a block scalar ends at the first non-indented line
      body.push(l.trim());
    }
    return body.join(' ').replace(/\s+/g, ' ').trim();
  }
  return (d[0] === "'" || d[0] === '"') && d.endsWith(d[0]) ? d.slice(1, -1) : d;
};

export type SkillEntry = { name: string; source: string; description: string };

// The user skills folder as a session-loadable source. The CLI autoloads that folder only through the
// 'user' settings source, which sessions keep off (every enabled user plugin and hook would ride along,
// see the settingSources line in agents.ts), so the folder rides as a local plugin instead: a manifest
// plus a skills symlink under the data dir, rewritten per boot (the symlink keeps the folder live, a
// skill added after boot needs no rebuild). The skills keep their bare allow-list names: the SDK matches
// the SKILL.md name and the directory name too, not just plugin:skill (verified against the real CLI:
// a wrapped skill answers both 'probe-skill' and 'user-skills:probe-skill' in the skills allow-list).
// No user skills folder, or none with a SKILL.md, or an unwritable data dir: undefined, sessions load
// no wrapper and allow-listed user skill names match nothing.
export const USER_SKILLS_PLUGIN: { type: 'local'; path: string } | undefined = (() => {
  const dir = join(claudeConfigDir(), 'skills');
  const skills = existsSync(dir) ? readdirSync(dir).filter((n) => existsSync(join(dir, n, 'SKILL.md'))) : [];
  if (!skills.length) return undefined;
  const wrap = join(DATA_DIR, 'user-skills-plugin');
  try {
    mkdirSync(join(wrap, '.claude-plugin'), { recursive: true });
    writeFileSync(join(wrap, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'user-skills' }));
    rmSync(join(wrap, 'skills'), { recursive: true, force: true });
    symlinkSync(dir, join(wrap, 'skills'));
  } catch { return undefined; }
  return { type: 'local' as const, path: wrap };
})();

// The attachable skills of this server: the repo's own jarvis-skills plugin, the skills of the plugin ids
// the squads store enables plus the user skills folder. Plugin skills carry their plugin-qualified name,
// user skills the bare folder name, exactly the strings the SDK allow-list expects. The repo plugin never
// sits in installed_plugins.json (the SDK loads it from the repo path), so it lists first from its own
// folders instead of the installed-plugins scan. Missing plugin, missing folder or unreadable file: the
// entry is skipped, never a crash (the catalog is a convenience listing).
export function skillsCatalog(plugins?: string[]): SkillEntry[] {
  const out: SkillEntry[] = [];
  const seen = new Set<string>();
  const add = (name: string, source: string, file: string) => { if (!seen.has(name)) { seen.add(name); out.push({ name, source, description: descriptionOf(file) }); } };
  for (const s of ARBITER_SKILLS) add(s, 'jarvis-skills', join(JARVIS_SKILLS, 'skills', s.slice('jarvis-skills:'.length), 'SKILL.md'));
  try {
    const installed = readJson(join(claudeConfigDir(), 'plugins', 'installed_plugins.json')).plugins;
    for (const id of plugins ?? []) {
      const dir = installed[id]?.[0]?.installPath;
      if (!dir || !existsSync(join(dir, 'skills'))) continue;
      let name = id;
      try { name = readJson(join(dir, '.claude-plugin', 'plugin.json')).name || id.split('@')[0]; } catch { /* no manifest: the id's own head */ }
      for (const s of readdirSync(join(dir, 'skills'))) {
        const file = join(dir, 'skills', s, 'SKILL.md');
        if (existsSync(file)) add(`${name}:${s}`, id, file);
      }
    }
  } catch { /* no installed plugins file: user skills still list */ }
  const user = join(claudeConfigDir(), 'skills');
  try {
    for (const s of readdirSync(user)) {
      const file = join(user, s, 'SKILL.md');
      if (existsSync(file)) add(s, 'user skills', file);
    }
  } catch { /* no user skills folder */ }
  return out;
}

// Every name the catalog lists: the default-on set of a squad without a `skills` field.
export const catalogSkillNames = (plugins?: string[]): string[] => skillsCatalog(plugins).map((s) => s.name);

// The squad's effective attached set. An absent `skills` field means default-all: every catalog skill
// loads (fresh-start parity with terminal Claude Code, the user tunes exceptions afterwards); a
// present array is the explicit set, the older configs keep their meaning. `skillsDisabled` subtracts
// from both: the central off-switch of the Skills tab. `all` is the caller's default-on set
// (catalogSkillNames of the store's plugins); it defaults to the no-plugins catalog.
export const attachedSkills = (squad?: Squad, all?: string[]): string[] => {
  const base = squad?.skills ?? all ?? catalogSkillNames();
  return base.filter((n) => !(squad?.skillsDisabled ?? []).includes(n));
};

// A role's effective skills: its own set is the fine-grained override - it wins over the central
// disabled set (a role can name a globally disabled skill back on) but stays within the squad's base
// (an explicit squad set still gates it, the older meaning); without one, the squad's effective set.
// A logist session runs with the effective set too (there is no logist skills field).
export const roleSkills = (squad: Squad | undefined, role: Role | undefined, all?: string[]): string[] => {
  if (role?.skills === undefined) return attachedSkills(squad, all);
  const base = squad?.skills ?? all ?? catalogSkillNames();
  return role.skills.filter((s) => base.includes(s));
};

// The arbiter's effective skills: its own jarvis-skills plus the squad's effective set, deduped.
export const arbiterSkills = (squad: Squad | undefined, all?: string[]): string[] => [...new Set([...ARBITER_SKILLS, ...attachedSkills(squad, all)])];
