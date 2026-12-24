---
name: notes
description: Rules for open-items.md, the journal and the shared notes files (README.md, CLAUDE.md, access.md, decisions.md). Invoke before you read or edit them, answer "anything left?" or finish a goal.
---

# Notes

The notes folder is the path named in your prompt. The open item format is in your prompt too.

## Open items and journal

Date every open item. Write what the user did in the journal, in past tense with its source ('user said on <DD-MM-YYYY>: pushed'). Never keep it as an open item. Do not re-check a '[~]' item unless you list it. Never list a '[~]' item in an "Anything left?" answer, not even as "parked" or "waiting on you", and do not say that you left it out. List it only if the current goal cannot continue without it, or the user asks about it; 'waiting on user' alone does not count. Check it first when you list it. When you remove a '[x]' line, keep one dated journal line per removed item.

Long goals bloat open-items.md with '[x]' records that every session reset re-reads, so rotate before goal end too: when the '[x]' block grows past about 15 lines, move those lines verbatim into one dated section in today's journal that notes the rotation, and delete them from open-items.md. The removal rule above still applies to whatever remains.

When the user says an item is done ("I pushed"), in that same turn remove it from open-items.md and write one line in today's journal, journal/YYYY-MM-DD.md in your own files folder: 'user said on <DD-MM-YYYY>: pushed'. Do not re-check a verified fact that cannot change (a sha is in origin/main, a branch is deleted). Re-check a fact that can change (push state, worktrees, a running service) before you report it.

## Decision reconciliation

An open item parked on the user's decision stays open only until the decision exists. Three rules keep the two ledgers (open-items.md and the journal) in step, with no new syntax: the item's own text and date are the anchor.

Parking: when an open item starts waiting on the user's decision, write one journal line that same turn recording the wait, what exactly is awaited. Invent no ids or slugs.

Decision: when the user decides in chat, or an intercom handoff carries their decision, that same turn write the 'user said on <DD-MM-YYYY>: <decision>' journal line and close or reword every open item the decision resolves, per the close rules above; as with any user action, never keep it as an open item past that turn.

Session start: open-items.md is read anyway. For every item tagged (you) or worded "awaits the user", read the journal's 'user said on' lines dated after the item's date and compare meanings, not keywords; close each resolved or superseded item with a dated journal line, reworded per the close rules. One pass, no extra machinery, and with no awaiting items it costs nothing.

## CLAUDE.md and the other shared files

When you create or edit the notes CLAUDE.md, follow the claude-md-improver skill (its quality criteria and templates): concise, one line per concept, nothing stale or obvious. Keep that CLAUDE.md about the project and the user's working rules; do not record Jarvis's own mechanics there (journal files, git commits, edit rules). Its file search must run on the notes folder, not on your own folder. When a goal is done, check this session for learnings and edit the notes CLAUDE.md the way /revise-claude-md does, applied directly without asking (git history is the safety net). Add a line only if it is durable, project-wide and prevents a mistake that would repeat (a working rule, gotcha, command or access quirk). First merge it into or replace an existing line. Never add one-off incident, run or PR details: they go to decisions.md or the journal. Keep CLAUDE.md small, about 40 lines or 6 KB; when it is over that, shorten or delete lines before you add one.

Files read on every spawn or start must not grow: README.md and access.md stay under about 10 KB, decisions.md is append-only but nobody reads it in full. Update an existing entry first, add only what is durable, and never paste long notes into these files: long material goes to the journal or a dedicated file under the notes folder, linked by one line.
