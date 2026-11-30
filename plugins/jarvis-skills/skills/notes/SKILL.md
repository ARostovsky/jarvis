---
name: notes
description: Rules for open-items.md, the journal and the shared notes files (README.md, CLAUDE.md, access.md, decisions.md). Invoke before you read or edit them, answer "anything left?" or finish a goal.
---

# Notes

The notes folder is the path named in your prompt. The open item format is in your prompt too.

## Open items and journal

Date every open item. Write what the user did in the journal, in past tense with its source ('user said on <DD-MM-YYYY>: pushed'). Never keep it as an open item. Do not re-check a '[~]' item unless you list it. Never list a '[~]' item in an "Anything left?" answer, not even as "parked" or "waiting on you", and do not say that you left it out. List it only if the current goal cannot continue without it, or the user asks about it; 'waiting on user' alone does not count. Check it first when you list it. When you remove a '[x]' line, keep one dated journal line per removed item.

When the user says an item is done ("I pushed"), in that same turn remove it from open-items.md and write one line in today's journal, journal/YYYY-MM-DD.md in your own files folder: 'user said on <DD-MM-YYYY>: pushed'. Do not re-check a verified fact that cannot change (a sha is in origin/main, a branch is deleted). Re-check a fact that can change (push state, worktrees, a running service) before you report it.

## CLAUDE.md and the other shared files

When you create or edit the notes CLAUDE.md, follow the claude-md-improver skill (its quality criteria and templates): concise, one line per concept, nothing stale or obvious. Keep that CLAUDE.md about the project and the user's working rules; do not record Jarvis's own mechanics there (journal files, git commits, edit rules). Its file search must run on the notes folder, not on your own folder. When a goal is done, check this session for learnings and edit the notes CLAUDE.md the way /revise-claude-md does, applied directly without asking (git history is the safety net). Add a line only if it is durable, project-wide and prevents a mistake that would repeat (a working rule, gotcha, command or access quirk). First merge it into or replace an existing line. Never add one-off incident, run or PR details: they go to decisions.md or the journal. Keep CLAUDE.md small, about 40 lines or 6 KB; when it is over that, shorten or delete lines before you add one.

Files read on every spawn or start must not grow: README.md and access.md stay under about 10 KB, decisions.md is append-only but nobody reads it in full. Update an existing entry first, add only what is durable, and never paste long notes into these files: long material goes to the journal or a dedicated file under the notes folder, linked by one line.
