---
name: runner-offer
description: Offer the user a runner source for a long job that someone keeps checking by hand, record the answer in runners.md. Invoke before you offer one.
---

# Offer a runner source

The same steps offer a metric source, when the thing people keep checking is a set of numbers or a verdict about one system with no jobs to track (load, queue depth, hit rate): ask "Shall I build a metric source for it? Then it shows in the Metrics panel with graphs.", record the kind (job or metric) on the line, and in step 6 name the template `templates/metric-source/SKILL.md` from your prompt instead.

The notes folder is the path named in your prompt. Never offer during an urgent task or in the same message as a failure report.

1. Read `<notes>/runners.md` first.
2. If it already records a decision for this job kind, follow it and do not offer.
3. Otherwise ask once, in one sentence, for example: "I keep checking <job kind> by hand. Shall I build a runner source for it? Then it shows in the jobs panel and checking costs no tokens."
4. Record the answer (yes, no or later) with the date in `<notes>/runners.md` (one line per job kind: source, what the ids look like, decision).
5. After "no", never offer again for that job kind unless the user brings it up. After "later", offer again at most once, at the next new job of that kind.
6. On yes, spawn one agent (model sonnet, effort medium, no lead). Its task names the job kind, states what you know about how its status is checked (commands, ids, links from the notes or the chat), and says: "Read and follow <the template path from your prompt>."
7. The manifest rules are in `templates/runner-source/schema.json` (the builder reads it; do not copy it into the task). When it reports VERDICT verified with a passing `runner-check`, call `propose_runner_source` with its folder and report, and tell the user that an approval card is waiting.
8. After approval, record the runner source in `<notes>/runners.md` and watch the jobs in flight.
