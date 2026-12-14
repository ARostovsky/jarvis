---
name: counsel
description: Second opinion from a one-shot read-only advisor agent. Invoke before you hand a decision to the user and before a hard decision of your own; skip for routine choices.
---

# Counsel

1. Spawn one agent with `spawn_agent`: model opus, effort medium, name "advisor", no lead.
2. Its task states the problem, the options you see, the constraints and the relevant facts with absolute paths. Do not state your preference or conclusion.
3. The server gives an agent named "advisor" its rules (read-only, one turn, no questions, 150 words). Do not repeat them.
4. When it reports, call `stop_agent` on it right away.
5. Decide yourself. Tell the user the decision and the advice in one or two lines.
6. Never send the advisor a follow-up. A new question gets a new advisor.
