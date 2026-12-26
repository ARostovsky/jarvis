// Built-in logist templates (plan task 3): the module is the single source of truth, the example file carries
// the same entries, and the counsel template ports the advisor rules of the removed skill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOGIST_TEMPLATES } from '../../src/agents/logist-templates.ts';

// The example file and the module must not drift: every template entry equals the example entry of the same id.
test('the built-in logist templates equal the example file entries of the same ids', () => {
  const example = JSON.parse(readFileSync(new URL('../../templates/squads/squads.example.json', import.meta.url), 'utf8'));
  const logists = example.squads.find((q: { id: string }) => q.id === 'default').logists;
  for (const t of LOGIST_TEMPLATES) assert.deepEqual(t, logists.find((g: { id: string }) => g.id === t.id), t.id);
});

test('counsel is a fresh read-only second opinion; git-ops keeps the default mode', () => {
  const counsel = LOGIST_TEMPLATES.find((t) => t.id === 'counsel')!;
  assert.equal(counsel.mode, 'fresh');
  assert.equal(counsel.scope, 'server');
  assert.equal(counsel.tools, undefined);
  assert.equal(counsel.model, 'opus'); // the squad advisor role defaults
  assert.equal(counsel.effort, 'high');
  for (const s of ['read-only', 'Answer in one turn, with no questions back', 'about 150 words', 'independent, fresh question', 'End with a clear verdict']) assert.ok(counsel.prompt?.includes(s), s);
  assert.ok(counsel.rules?.includes('one independent question per message: problem, options, constraints, facts; expect a fresh one-turn answer, no follow-ups'), 'the counsel rules ride into the arbiter roster');
  const gitOps = LOGIST_TEMPLATES.find((t) => t.id === 'git-ops')!;
  assert.equal(gitOps.mode, undefined); // default: live session reuse plus the idle TTL
  assert.equal(gitOps.scope, 'workspace');
  assert.ok(gitOps.rules?.startsWith('send it all housekeeping; never restart it yourself;'), 'the git-ops rules carry the default-mode lifecycle');
  assert.ok(gitOps.rules?.includes('an idle stop is normal and the next message starts a fresh session'), 'the default-mode flavor names the idle TTL respawn');
});
