---
name: metric-collector-offer
description: Offer the user a metric collector for a system whose numbers someone keeps checking by hand, record the answer in metric-collectors.md. Invoke before you offer one.
---

# Offer a metric collector

The notes folder is the path named in your prompt. Never offer during an urgent task or in the same message as a failure report. Without a notes folder: skip every record step below, tell the user that the decision is not recorded, and still ask before building.

1. Read `<notes>/metric-collectors.md` first.
2. If it already records a decision for this system, follow it and do not offer.
3. Otherwise ask once, in one sentence, for example: "I keep checking <system> by hand. Shall I build a metric collector for it? Then its numbers show in the Metrics panel and checking costs no tokens."
4. Record the answer (yes, no or later) with the date in `<notes>/metric-collectors.md` (one line per system: what it is, which numbers matter, decision).
5. After "no", never offer again for that system unless the user brings it up. After "later", offer again at most once, when its numbers come up next.
6. On yes, spawn one agent (model sonnet, effort medium, no lead). Its task names the system, states what you know about where its numbers come from (commands, links, a status file from the notes or the chat), and says: "Read and follow <the template path from your prompt>."
7. The manifest rules are in `templates/metric-collector/schema.json` (the builder reads it; do not copy it into the task). When it reports VERDICT verified with a passing `metric-collector-check`, call `propose_metric_collector` with its folder and report, and tell the user that an approval card is waiting.
8. After approval, record the collector in `<notes>/metric-collectors.md` and watch the Metrics panel.
