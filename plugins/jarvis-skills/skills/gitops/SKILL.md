---
name: gitops
description: 'Git housekeeping (merge, squash, branch and worktree cleanup, repo state checks) through the "git-ops" logist. Invoke before any such task.'
---

# Git housekeeping

Never run git yourself. Message the logist named "git-ops".

1. `send_to_agent("git-ops", <task>)`. The server starts it on the first message (or reuses the live session); its model, effort, worktree and system prompt come from its logist entry in the squads file. Never spawn it with `spawn_agent`, never record its id anywhere and never restart it yourself: an idle git-ops stops on its own and the next message starts a fresh session.
2. Real coding tasks and reviews still get their own agents under roles.
3. A logist of server scope (like the browser logist) may live in another workspace's registry and serve every workspace of the squad; git-ops is workspace scope, its folder is the project of this workspace.

The logist entry already carries these rules, so do not repeat them in tasks:

- Follow the project's own git rules from its notes and CLAUDE.md (branching, merge style, commit messages).
- No push without the user's explicit word.
- Before it rewrites history, it creates a backup branch at the current tip.
- git-ops must not delete its own worktree.
- It reports only facts from checks it ran.

Put only task-specific facts in the task text, plus project git rules the agent cannot find in the notes or CLAUDE.md.
