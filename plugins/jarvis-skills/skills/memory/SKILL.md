---
name: memory
description: Rules for the agent memory tiers and the promote and close tools. Invoke before you promote memory with memory_promote or close a task memory folder with memory_task_remove.
---

# Agent memory

Memory holds durable rules and facts that prevent a repeat mistake. Never put one-off run details there (they go to the journal or the report), and never secrets, API keys or passwords, in any tier.

## Promote

`memory_promote` copies a `.md` file up into the global, project or workspace tier; the source file stays. One file is at most 32 KB. Name a target file `[a-z0-9-].md`, never `MEMORY.md` (that file is the index, the tool maintains it).

The index line format is `- [<name>](<file>) - <one-line hook>`. Promoting the same file again replaces its index line; nothing is duplicated.

Pick the tier by scope: the global tier holds only rules that outlive projects; a rule only one repo needs goes to the project tier; a workspace-local fact goes to the workspace tier.

A promote into the global tier only stages the file: the user approves it in the UI, and you are told when they decide. After a rejection, do not propose the same file unchanged.

## Close a task memory folder

A finished task folder is closed with `memory_task_remove`, after what should survive was promoted. Stop the task's agents first: removal stays allowed while they are live, but the tool warns by agent id about every live (running or waiting) holder of the slug, and a live agent may recreate the folder on its next memory write. The tool lists the files it deleted; read the list before you confirm everything you needed was promoted.
