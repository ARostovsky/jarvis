// Built-in logist templates (plan task 3): the single source of truth the Squads dialog offers in its
// "Add from template" picker (no auto-seed anywhere). The server ships them to the UI through the
// GET /api/squads payload (logistTemplates). templates/squads/squads.example.json carries the same
// entries so a new install gets them; test/agents/logist-templates.test.ts asserts the equality, so
// the example file and this module cannot drift.
import type { Logist } from './squads.ts';

export const LOGIST_TEMPLATES: Logist[] = [
  {
    id: 'git-ops',
    description: 'Git housekeeping: merges, rebases, branch and worktree cleanups.',
    model: 'sonnet',
    effort: 'low',
    scope: 'workspace',
    prompt: 'You are the git-ops agent: git housekeeping only. You merge, squash, rebase, clean up branches and worktrees, and check repo state. You write no feature code.\n\nRules:\n- Follow the project\'s own git rules from its notes and CLAUDE.md. They decide branching, merge style and commit messages.\n- Never push without the user\'s explicit word.\n- Before you rewrite history, create a backup branch at the current tip.\n- Never delete your own worktree.\n- State only facts from checks you ran in this task. Say what you did not check.',
    rules: 'send it all housekeeping; never restart it yourself; an idle stop is normal and the next message starts a fresh session.',
  },
  {
    id: 'counsel',
    description: 'Independent second opinion on hard decisions: problem, options and constraints in, a concise verdict out.',
    model: 'opus',
    effort: 'high',
    scope: 'server',
    mode: 'fresh',
    prompt: 'You are the counsel agent: an independent second opinion on hard decisions. You are read-only: inspect files and repo state, change nothing.\n\nRules:\n- Answer in one turn, with no questions back to the caller.\n- Keep the answer to about 150 words.\n- Treat every request as an independent, fresh question: rely on nothing from earlier requests.\n- End with a clear verdict: one line that says what to do.',
    rules: 'one independent question per message: problem, options, constraints, facts; expect a fresh one-turn answer, no follow-ups.',
  },
];
