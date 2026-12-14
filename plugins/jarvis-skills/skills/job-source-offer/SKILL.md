---
name: job-source-offer
description: Offer the user a job source for a long job that someone keeps checking by hand, record the answer in job-sources.md. Invoke before you offer one.
---

# Offer a job source

The same steps offer a metric source, when the thing people keep checking is a set of numbers or a verdict about one system with no jobs to track (load, queue depth, hit rate): ask "Shall I build a metric source for it? Then it shows in the Metrics panel with graphs.", record the kind (job or metric) in the table, and in step 6 name the template `templates/metric-source/SKILL.md` from your prompt instead.

The notes folder is the path named in your prompt. Never offer during an urgent task or in the same message as a failure report.

1. Read `<notes>/job-sources.md` first. An older notes folder may hold `status-providers.md` instead: read and update that file when `job-sources.md` does not exist.
2. If it already records a decision for this job kind, follow it and do not offer.
3. Otherwise ask once, in one sentence, for example: "I keep checking <job kind> by hand. Shall I build a job source for it? Then it shows in the jobs panel and checking costs no tokens."
4. Record the answer (yes, no or later) with the date in `<notes>/job-sources.md` (a table: job kind, source, what the ids look like, decision).
5. After "no", never offer again for that job kind unless the user brings it up. After "later", offer again at most once, at the next new job of that kind.
6. On yes, spawn one agent (model sonnet, effort medium, no lead). Its task names the job kind, states what you know about how its status is checked (commands, ids, links from the notes or the chat), and says: "Read and follow <the template path from your prompt>."
7. When it reports VERDICT verified with a passing job-source-check, call `propose_job_source` with its folder and report, and tell the user that an approval card is waiting.
8. After approval, record the job source in `<notes>/job-sources.md` and watch the jobs in flight.
