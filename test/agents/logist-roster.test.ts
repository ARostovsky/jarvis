// The arbiter prompt carries a roster of the active squad's logists, so a context reset does not erase
// which long-lived sessions exist. One line per logist with its arbiter-facing rules; the squad's prompt
// bodies stay out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Squad } from '../../src/agents/squads.ts';

const tmp = mkdtempSync(join(tmpdir(), 'jarvis-logist-roster-'));
process.env.XDG_DATA_HOME = join(tmp, 'data'); // read when agents.ts loads
const { createWorkspace } = await import('../../src/agents/agents.ts');
const { logistsRoster } = await import('../../src/agents/agents-prompts.ts');
const { parseStore, squadsFile } = await import('../../src/agents/squads.ts');

const role = { id: 'coder', description: 'c', model: 'sonnet' };
mkdirSync(dirname(squadsFile()), { recursive: true });
writeFileSync(squadsFile(), JSON.stringify({
  version: 1,
  defaultSquadId: 's-glm',
  squads: [
    { id: 's-glm', name: 'GLM', roles: [role], logists: [
      { id: 'counsel', description: 'Independent second opinion.', model: 'opus', mode: 'fresh', rules: 'one independent question per message: problem, options, constraints, facts; expect a fresh one-turn answer, no follow-ups.' },
      { id: 'browser', description: 'Holds the shared browser.', model: 'sonnet', tools: ['playwright'] },
      { id: 'muted', description: 'Turned off in the squad.', model: 'sonnet', disabled: true },
    ] },
    { id: 's-other', name: 'Other', roles: [role], logists: [{ id: 'ghost', description: 'Other squad logist.', model: 'sonnet', mode: 'alwaysOn' }] },
    { id: 's-empty', name: 'Empty', roles: [role] },
  ],
}));

const squad = (id: string) => parseStore().store.squads.find((q) => q.id === id);

test('arbiter prompt: the active squad\'s logists appear as one line each, addressed by plain id', () => {
  const p = createWorkspace({ id: 'w-r1', name: 'r' }).arbiterPrompt();
  assert.ok(p.includes('# Logists of your squad'), 'the roster block is there');
  assert.ok(p.includes('address each with send_to_agent("<id>", <message>), never spawn it with spawn_agent. Each row\'s rules are binding:'), p.slice(-600));
  assert.ok(p.includes('- counsel - Independent second opinion. (mode fresh) Rules: one independent question per message: problem, options, constraints, facts; expect a fresh one-turn answer, no follow-ups.'), p.slice(-600));
  assert.ok(p.includes('- browser - Holds the shared browser. (mode default, MCP: playwright)'), p.slice(-600));
  assert.ok(!p.includes('- browser - Holds the shared browser. (mode default, MCP: playwright) Rules:'), 'a row without rules renders exactly as before');
  assert.ok(!p.includes('ghost'), 'the other squad\'s logist stays out');
  assert.equal(p.split('- counsel - ').length - 1, 1, 'the counsel line appears once');
});

test('arbiter prompt: a workspace on another squad sees that squad\'s logists only', () => {
  const p = createWorkspace({ id: 'w-r2', name: 'r2', squadId: 's-other' } as never).arbiterPrompt();
  assert.ok(p.includes('- ghost - Other squad logist. (mode alwaysOn)'), p.slice(-600));
  assert.ok(!p.includes('- counsel - '), 'the default squad\'s counsel line stays out');
  assert.ok(!p.includes('Holds the shared browser'), 'the default squad\'s browser line stays out');
});

test('arbiter prompt: a squad without logists injects no roster block', () => {
  const p = createWorkspace({ id: 'w-r3', name: 'r3', squadId: 's-empty' } as never).arbiterPrompt();
  assert.ok(!p.includes('# Logists of your squad'), 'no dead weight for an empty squad');
  assert.equal(logistsRoster(squad('s-empty')), '');
  assert.equal(logistsRoster(undefined), '');
  assert.equal(logistsRoster(squad('s-glm')).split('\n').length, 6, 'two leading newlines, a header line, an intro line and one per live logist');
});

test('a disabled logist stays out of the roster unless the workspace overrides it on', () => {
  const p = createWorkspace({ id: 'w-r4', name: 'r4' }).arbiterPrompt();
  assert.ok(!p.includes('- muted'), 'the disabled logist is not addressed');
  assert.ok(p.includes('- counsel -'), 'the enabled ones stay');
  assert.ok(logistsRoster(squad('s-glm'), { muted: 'on' }).includes('- muted - Turned off'), 'an on override restores the line');
  assert.ok(!logistsRoster(squad('s-glm'), { counsel: 'off' }).includes('- counsel'), 'an off override drops an enabled one');
});

// The redesign's reference rendering (the glm squad of the after-text): every row carries its own rules, the header binds them.
test('a roster of rules-carrying logists renders the glm reference block', () => {
  const glm: Squad = {
    id: 'glm', name: 'glm', roles: [role], logists: [
      { id: 'git-ops', description: 'Git housekeeping: merges, rebases, branch and worktree cleanups.', model: 'sonnet', mode: 'alwaysOn', rules: 'send it all housekeeping; never restart it yourself; it never idles out.' },
      { id: 'browser', description: 'Holds the shared playwright browser for every workspace.', model: 'sonnet', tools: ['playwright'], rules: 'send it browser and screenshot-driving work; it owns the shared browser session.' },
      { id: 'web-lookup', description: 'Quick web lookups: single facts, companies, people, prices. Haiku-class, short answers with source link.', model: 'haiku', rules: 'send it single-fact questions; expect a short answer with a source link.' },
    ],
  };
  assert.equal(logistsRoster(glm), `\n\n# Logists of your squad
Long-lived sessions; address each with send_to_agent("<id>", <message>), never spawn it with spawn_agent. Each row's rules are binding:
- git-ops - Git housekeeping: merges, rebases, branch and worktree cleanups. (mode alwaysOn) Rules: send it all housekeeping; never restart it yourself; it never idles out.
- browser - Holds the shared playwright browser for every workspace. (mode default, MCP: playwright) Rules: send it browser and screenshot-driving work; it owns the shared browser session.
- web-lookup - Quick web lookups: single facts, companies, people, prices. Haiku-class, short answers with source link. (mode default) Rules: send it single-fact questions; expect a short answer with a source link.`);
});

// The MCP name (servers) and the Tools tail (built-in allow-list) are distinct roster parts, each
// riding its row only while the logist names one.
test('the roster names MCP servers as MCP and appends a Tools tail only for a logist with an agentTools list', () => {
  const both: Squad = {
    id: 'both', name: 'both', roles: [role], logists: [
      { id: 'narrow', description: 'narrow logist', model: 'sonnet', tools: ['pw'], agentTools: ['Read', 'Bash'] },
      { id: 'no-tools', description: 'plain logist', model: 'sonnet' },
    ],
  };
  const out = logistsRoster(both);
  assert.ok(out.includes('- narrow - narrow logist (mode default, MCP: pw, Tools: Read, Bash)'), out.slice(-600));
  assert.ok(out.includes('- no-tools - plain logist (mode default)'), out.slice(-600)); // no list: neither tail rides the row
});
