# One benchmark matrix, every number on screen

This page walks one real-shaped piece of work through Jarvis: a benchmark matrix over Bugport, a frozen set of 500 benchmark instances spread across five repositories. A benchmark is the task set; a harness is the runner paired with a model; the unit of the experiment is the model+harness pair. One lane is one pair running one full pass over the 500 instances, submit every instance, wait on its harness run, grade the verifier rewards. Eight lanes make the matrix, and it reads both ways: how the models compare under the same harness, and how the harnesses compare over the same model. The results come last, and they are the point: every pass rate, verdict count and dollar figure this page names is on screen somewhere, in a report, a tile, a panel or a dialog, and the machinery that produced them comes first.

Every workspace, connection, agent, repository and cluster name on this page is a placeholder; the numbers are chosen so each one teaches the rule it stands for. The lane's model and harness names are invented stand-ins too: nothing on this page names or ranks a real model or a real harness. The one thing kept real is the desk cast, the squad Jarvis spawns from its plain default login, which names the product's own default models because they are the product's defaults, not benchmark verdicts. Nothing on this page is new machinery. Each stage names the feature it uses and links to its own reference page, and the closing table maps the whole run to those pages.

Contents:

- [The run](#the-run)
- [The desk of the run](#the-desk-of-the-run)
- [The workspace and its setup](#the-workspace-and-its-setup)
- [The connection and the squad](#the-connection-and-the-squad)
- [The spec and the launch](#the-spec-and-the-launch)
- [Watching the runs](#watching-the-runs)
- [The numbers that steer the pool](#the-numbers-that-steer-the-pool)
- [The results, live](#the-results-live)
- [The one hand answer of the run](#the-one-hand-answer-of-the-run)
- [The ops loop](#the-ops-loop)
- [The finale of the run](#the-finale-of-the-run)
- [The map of the run](#the-map-of-the-run)

## The run

The goal in plain words, given once to the Jarvis of the desk workspace:

> The Bugport set is frozen at 500 instances across five repos, shuffled start order. Run the matrix: one lane per model+harness pair, one full pass over every instance each, grade the verifier rewards, and hand me the report that reads both ways. The walked lane is Meridian 4.2 on Loom, keep it under $240. Nothing needs me unless money is involved.

From that sentence the run unfolds in stages, and the page follows the same order:

1. one pipeline drives a whole lane: submit an instance to the benchmark gateway, wait on its harness run, grade the rewards, three steps and no chat per instance;
2. the harness spends the money and the desk spends cents: each run reports its own cost, the ceiling of $240 belongs to the walked lane, and the desk side, the spec, the batch source, the collectors and the reports, lands under sixty cents;
3. the verdicts land in one matrix report with three tables, the model table, the harness table and the per-repo detail of the walked lane, and the chat stays flat, counts only;
4. two failures happen, one heals itself and one waits for a hand answer, and both are visible with their causes;
5. a cron, a batch runner source and three metric collectors watch the whole thing, and nothing asks for a person until the money question does.

Two invariants hold the whole run together, and both are worth naming before anything moves:

- **The event log is the source of truth.** Every turn, verdict, escalation, pool change and report is an event on disk first. A restart rebuilds the lane from it, the archive keeps it, nothing lives only in memory.
- **Nothing is spent without a visible reason.** Every harness run carries its cost in the jobs board, the escalation note sums the run spend, the workspace tab sums the desk, and each guard pauses the run in the open before it takes more.

## The desk of the run

The lane happens on one workbench, and the workbench is the point. Jarvis in the middle, the chat on the right, and the dock above the chat log holding every panel the lane lives on: the metrics cards, the pipeline panel, the crons. This is the desk right after launch:

![The workbench of the walked lane right after launch: the three writers at work on the map with their context shares, the chat on the launch line with the green autoscale grow line under it, the dock's metrics cards with their morning of sparkline history and the lane's first minutes at its edge, the lane pipeline and the crons above the log](screenshots/showcase/desk-launch.png)

The launch line carries the whole contract in one sentence: Bugport lane Meridian 4.2 + Loom, submit, wait and grade, pool of 4 with autoscale 4 to 12 on the pod and cluster action rows, ceiling $240. Under it the first autoscale line lands in the product's own words, `autoscale grows the pool of bugport-meridian42-loom: 4 -> 5`, the proof the tick moved on its first read, and below that the first verdicts arrive as counts, never as per-instance chatter: 5 of the first 8 graded instances verified, 2 partial, 1 failed.

The pipeline panel under the dock head is the lane's pulse from its first minute: the chips count the whole pass, five rows already sit at their watched harness runs with their fleet check columns, and the crons panel lists the three timers of the watch. The metrics cards carry real graphs at launch: the collectors polled through the idle morning before the lane started, so every sparkline already holds its morning of history, and the lane's first minutes sit at the newest edge of it. The values on the cards continue the morning's own series, and a later chapter shows what the cards look like nine hours into the lane.

The desk did its work before launch. Three agents wrote the machinery and sit at work on the map with their context shares in their subtitles: the spec writer on the lane spec (17 percent of its window), the batch author on the harness batch source (9 percent), the collectors writer on the pod, cluster and board collectors (31 percent). The report writer finished the report skeleton and sits fresh from it, and the whole desk cost fifty cents of the squad's fifty dollars. The cast is the squad's own: the manifest writers on Opus 5.6 at high effort, the report writer on Haiku 5.5 for the cheap skeleton, the arbiter on Sonnet 5.6 at medium, the product's default, all on the plain Anthropic login, and the node subtitles name the raw ids the way a default setup reads. A lane of hours folds its own history so the map stays readable from the first instance to the last: leads fold their helpers into a count badge, idle agents slide behind the gray pool handle after ten quiet minutes.

The workspace is a tab with its own map, its own Jarvis and its own spend. The strip at the bottom left carries the via line, the squad and the connection of the open workspace, and the health dot beside it: green after a good run through that connection, amber when it is slow or rate limited, red on an auth or network error. During the benchmark gateway's rate-limit hour that amber dot was the first place the run said so.

![The status strip: the via line with the squad and connection, and the health dot](screenshots/showcase/status-bar.png)

## The workspace and its setup

The lane runs in one workspace, the Bugport desk by name, because the chat, the spend counter and the pipeline belong to a workspace, and the 500 instances were never going to interleave politely in anyone's chat. The `+` tab opens the New workspace form: a name, the project folder, the notes folder and the squad.

![The New workspace form: name, project, notes folder, squad picker](screenshots/showcase/new-workspace.png)

The notes folder matters more here than it looks. It is where the reports land, where the open items panel reads from, and where the durable lessons of the run are written before they are promoted. Right-click the workspace tab and Workspace setup holds the per-workspace decisions in one dialog: the notes folder, the squad with this workspace's own cost override, which runner sources and which collectors this workspace may use, and which metrics its panel shows.

![The Panel metrics tab of Workspace setup: curated collectors, the search, the shown counts](screenshots/showcase/workspace-setup.png)

One more workspace watches the runs, the harness board. The board exists because of an honest product rule: an id a pipeline item waits on is polled by the pipeline and is never a jobs row of the same workspace, so the live five read on the pipeline's own rows and the flat board of all nine runs, live and finished, lives next door. Two workspaces, one batch source, and a later chapter shows both boards.

## The connection and the squad

The lanes run against a benchmark gateway, and nothing about an eval requires the models under evaluation to be written into connections: the harness of each lane drives the gateway on its own for its runs, Meridian 4.2 for the walked lane and Meridian 3.9 for the harness comparison, and nothing else ever calls them. The registry of the shot below keeps the gateway stored beside the login anyway, and the row still carries the desk's own truth: not used by any squad. No Jarvis role resolves to the gateway, no agent of the desk sits on it, and the squad is its own cast, the arbiter and the writers, on the plain default Anthropic login.

![The Connections dialog: the login row, a stored connection, its model table and the Settings block](screenshots/showcase/connections-dialog.png)

The desk itself needs none of that: it runs on the plain default Anthropic login, the built-in one with no base URL and no key to manage, and the squad below names it. Every workspace runs on a squad: the role pool its Jarvis spawns from, the cost ceiling and the session limits. The squad decides three things at once for a workspace: which connection a role resolves to, how much a session may spend before it wraps up, and how much the whole workspace may spend before new agents are refused.

![The squad edit dialog: the General tab with the arbiter, the ceiling and the limit chips](screenshots/showcase/squad-edit.png)

Two guards sit above the run's own spend, and their order is deliberate:

- The **session budget** of each agent wraps up a single session that talks too much. In this run no session comes close; the writers each delivered one artifact and stopped.
- The **squad ceiling** is sized for the eval squad, 10 dollars per session and 5 dollars per agent, fifty dollars over the squad's ten members, because the lane's real money is harness-side, reported by the runs themselves and guarded by the ceiling's own ledger. The ceiling never stops an agent that is already running, and it never kills a turn mid-flight: it pauses the intake of new work and lets the in-flight work land. A guard that destroyed work to save money would cost more than it saves.

The $240 ceiling is not a guard anyone configured: it is the payer's own number, promised once in the goal sentence, and the machinery keeps it honest by carrying the running spend into every escalation note and every digest instead of letting it live in anyone's head.

## The spec and the launch

One pipeline spec, named `bugport-meridian42-loom` in the workspace catalog. The YAML is short because the run is honest about its shape:

```yaml
pipeline: bugport-meridian42-loom
version: 2
description: Bugport lane Meridian 4.2 + Loom - one full pass over the 500 frozen instances, submit every instance, wait on its harness run, grade the verifier rewards.
source: {kind: list, items: [ ...the 500 frozen instances, benchmark ids like cms-platform__cms-platform-0214, shuffled start order, each linked to the tracker... ]}
goal: {done: all}
pool: 4
arbiter: false
escalate:
  to: arbiter
  rules:
    - {signature: rate-limit, to: user}   # money class: only the payer answers
    - {signature: oom-*, to: step:submit}   # infra class: the known cure, nobody is asked
  same_failure: 3
start: submit
steps:
  submit:   # a script step: the benchmark gateway takes the instance, ends with REF: the harness run id
  wait:     # a watch on the harness-runs batch source: verified and failed both move on to the grade
  grade:    # a script step: the grade reads the verifier rewards, both verdicts land as done
checks:
  fleet:    # the same batch source feeds the Runner, Tests and Region columns of the panel
pool_autoscale: {metrics: [{name: harness-pods, actionRow: action}, {name: inference-health, actionRow: action}], every: 300, min: 4, max: 12}
```

The decisions that make the run cheap are all in the first lines:

- **Three steps, no chat.** Submit, wait and grade are a script, a watch and a script. A clean verdict on a step with `arbiter: false` costs zero arbiter turns: the server makes the move itself, logs it and shows it in the panel. The arbiter's turns are spent on the dirty instances only, which is the whole economy of a 500-instance run.
- **Pool 4 with autoscale 4 to 12.** The pool is the width of the lane, and the autoscale, not a guess, decides it: it grew to 5 on its first tick and the cluster's action row held it there.
- **escalate.rules before escalate.to.** The rules are checked top down and the first matching signature decides. The rate limit is a money question, so it goes to the user no matter what the default says; the oom eviction is an infra hiccup with a known cure, so its rule reruns the instance into submit, an auto-heal that asks nobody. `same_failure: 3` watches for the wave that would turn bad luck into a cause.

A script step ends with the lines the next step needs, and the report is the only channel: `VERDICT:` to cross a boundary, `REF:` to hand the harness run id to the watch, `SIGNATURE:` to name a failure class for the rules. The grade accepts both verdicts and lands them as done, because a failed run is a graded answer, not a question, and only a crash escalates.

Before the spec starts, `jarvis pipeline-check` reads it offline and answers in plain lines: the step count, the source kind, the goal, the pool, and a warning for anything that smells off. The read-only SPEC tab of the dialog is the running snapshot, not the file:

![The SPEC tab: the flow steps with a script step's exit-code routes, the autoscale config with its overridden markers](screenshots/showcase/pipelines-spec-tab.png)

While the lane lives, the spec file on disk is still the spec: the server hashes it every few seconds and applies a valid change at once, logged as a reload. An invalid or half-written file changes nothing. The instance list is frozen for exactly this reason; the frozen list is a promise the reload machinery keeps honest.

`pipeline_start` reads the file, checks it, snapshots it and fills the pool. The panel below the map is the lane's pulse, and this is the mid-run hour:

![The walked lane at its mid-run hour: the chips counting the whole pass, the pool at 5 under the AUTO tag, the healed rerun with its badge, the fleet check columns](screenshots/showcase/lane-midrun-panel.png)

The summary chips count what matters in a fixed order: 5 running, 282 queued, 213 done, 500 total. The pool sits at 5 under the cyan AUTO tag. The rows read the way the desk keeps them: the instance id first, its title second, then the run's own facts. The five rows at the watch step carry their harness runs with live times and run links, the oldest shows its healed badge, and the check columns beside every row, Runner, Tests, Region, come from the same `checks` entry: one approved batch source, a few fields of its rows, polled and displayed. A check never moves an item and never wakes anyone; it is the run's own scoreboard, live, without a model in the loop.

The dialog behind the panel button holds the whole pipeline at once. The RUNS tab is the ledger of the run: the steps as tabs, the needs-you block with its answers, the running rows with their live times, the queue under them.

![The Pipelines dialog: the rail with the running pipeline and the catalog, the Needs you block with its answers, the queue](screenshots/showcase/pipelines-dialog.png)

Agents still run in their own permission world: a desk writer that wants a shell command shows up in the Questions dialog like any agent, ALLOW and DENY below the command, and the step waits.

![A permission pane in the Questions dialog: the agent wants to run a shell command, ALLOW and DENY below it](screenshots/showcase/approve.png)

Every step agent keeps its own log, and the log is the run's evidence, not decoration: the messages, the tool calls with their wall times and the cost per turn. When a grading number looks wrong three hours later, the question is answered from the desk, not from memory.

![An agent's log: the task, messages to its helpers, a board note, the cost](screenshots/showcase/agent.png)

![An agent's tool calls: the bugport-submit and bugport-grade lines, each with its wall time](screenshots/showcase/agent-tools.png)

## Watching the runs

A benchmark instance is not a chat task. It is a long job: a process starts, the harness works the repo, the verifier pays out rewards. Nothing about that needs a model, so nothing about it spends desk tokens. The runs are watched by a batch runner source, a small approved program that reads the state of every due harness run and prints it as JSON.

The batch flag is the whole point: one program run covers every due run at once, so a poll costs one process however many runs are live, never one process per run (the [batch mode](RUNNERS.md) calls that one covering run a sweep; the on-screen description stays plainer, polled in one batch). Approval pins the source by hash: before every spawn the server hashes the folder again, and a changed source stops and asks for a new approval instead of running code nobody read. That pin is why the lane's numbers can be trusted: the program that reported them is byte-for-byte the one that was approved.

![The Runners dialog on the harness-runs batch source: the approval row, the Jobs tab with the lane's runs, the failed run with its cause inline](screenshots/showcase/runners-batch.png)

The same runs sit flat on the Jobs panel of the harness board workspace, every state as an edge color and every row with its instance and its spend, the mid-run hour in one picture:

![The Jobs panel of the harness board: the failed run with its error inline, the live runs with their spends, the header chips counting them](screenshots/showcase/jobs-panel.png)

Both pictures hold the same moment. The five live runs sit at their patch, verify and setup steps with their spends beside them, $0.34 and $0.29 and $0.36 and $0.08 and $0.41 deep, the healed rerun among them; the failed run tells its cause inline, the harness lost the run at the cluster reload, no verifier rewards, $0.35 spent; the finished runs keep their spans and their spends, all 34 of 34 tests for $0.44 on the freshest one. A poll costs no tokens: the Jobs panel, the pipeline watches and the check columns all read the same rows.

The panel earns its keep in the small mechanics too. Rows sort failed first and the most recent change next, and a dragged order sticks per workspace. The workspace tab itself carries the state as a badge, so the board of another workspace is readable from a corner of the tab bar without switching to it. And every poll of every run keeps a log on disk, argv and rows and stderr, secret shapes redacted, so the evening a number looks wrong the evidence is already on the desk.

## The numbers that steer the pool

Two collectors watch the lane from the outside, and both print one extra row, an `action` row with the word grow, hold or shrink. The pipeline's `pool_autoscale` section names both rows as its metric targets, and every five minutes the pool moves by the worst of the two words: the pods say grow, the cluster says hold, the pool holds; either one says shrink, the pool shrinks. Five minutes, not five seconds, because a pool that reacts to its own queue noise just oscillates.

![The Metric collectors dialog: the Harness pods collector selected with its healthy strip and its day of history, the Inference cluster and Ticket board rows beside it, the failing Verifier status row with its 503](screenshots/showcase/collectors-dialog.png)

The three live rows of that list are the lane's watch: the harness pods collector with its healthy verdict and its pod counts, the inference cluster with its queue and latency figures, the ticket board with its open, graded and stuck rows. The fourth row is there on purpose: the verifier status collector's last poll was refused with HTTP 503 from the verifier board's own feed, its verdict reads failed in red, and the error sits in its detail for anyone who clicks. A collector that cannot answer says so; it never serves a stale number as if it were fresh. And a failed collector never reaches a Metrics panel card, so the panel and the dialog never contradict each other.

The binding order is the quiet design of the whole autoscale. At the mid-run hour the cluster's KV share is past its warn line with room for 0 more runs, the pods have room for 9 more harness pods, and the spec's range reaches to 12. The cluster binds first, the pods second, the range last, so the pool grows only as fast as the slowest constraint and the lane never pays for pods its inference cluster cannot feed. The two reason tiles say it in words: the cluster's KV past the warn line, the pods' node budget.

![The pool line of an autoscaled pipeline: the state chip, Pool: auto, the stepper, the pressed Auto toggle, the limits text](screenshots/showcase/pipeline-autoscale.png)

The limits text carries the whole policy: the autoscale range the spec set, the server's hard cap above it. The pipeline of the shot is a second, smaller one whose pool ticks on its own pair of targets, a CI health verdict and a queue-depth action row; the mechanics are the same ones the lane's two collectors drive. A manual value handed over the line suspends the autoscale, and the amber Auto button hands the pool back.

Because the walked lane's pipeline ticks on the two collectors, an update proposal of either one carries a warning before any decision: the pipelines that depend on it, by name. The guard is informational, it never refuses, it just makes sure nobody rewrites a script the pool is steering by without knowing it.

![The review pane of a proposal a pipeline ticks on: the cyan pipeline chip, the muted pipeline names line under the head, the amber warning bar](screenshots/showcase/collectors-dependents.png)

## The results, live

The finale is a table, and the mid-run hour reads as tiles on the Metrics panel, three collector cards in the three verdict colors. The colors are the story: the Harness pods card green, its verdict healthy, the pool's first input; the Inference cluster card amber, its verdict warn, the KV past the warn line and one run lost at the reload; the Ticket board card red, its verdict bad, the board sync behind on its graded rows. Thirty tiles all told, ten to a card and every row of the panel full, the way a real setup's twenty to forty collected metrics read, every number a tile with the day behind it:

![The Metrics panel of the walked lane at its mid-run hour: the Harness pods, Inference cluster and Ticket board cards, thirty tiles, every row full, every tile with its day of history behind it](screenshots/showcase/eval-metrics.png)

Ten tiles fill each card's rows. The pods card carries the oom eviction in its own amber tiles, one restart and one eviction; the cluster card carries the reload casualty and the token pace past its 40 ms line in its two red tiles, one lost run and one ITL, and its tail latency holds its warn stripe; the board card still reads its numbers, 287 open, 213 graded, the stuck rows counted in warn and red. The sparklines span the idle morning and the nine hours of the lane, one line per tile in the colour of the verdict its value sits in, and the series breathe, long rises, real dips at the oom eviction and the cluster reload, the way a day of real polls draws.

Nothing here wakes the arbiter. The cards are for eyes, and for the pool autoscale, which reads the same action rows: the previous chapter shows what the pool does with them.

## The one hand answer of the run

Two failures marked the run, and the machinery treated them differently on purpose.

The first was cheap and boring, which is the point. Nine hours in, the first harness run of cms-platform__cms-platform-0214 lost its pod to the node memory limit mid-patch. The grade named the class, `SIGNATURE: oom-evicted`, and the spec's heal rule reran the instance into submit on its own: attempts reset, no one was asked, and the rerun took its place on the board with its healed badge and its own run id. An infra failure with a known cure heals itself; three identical ones would pause the pipeline instead, because three identical failures are not bad luck any more, they are a cause.

The second failure is the chapter that carries the run. Fourteen hours in, with 333 instances graded, the benchmark gateway answered the submit of push-gateway__push-gateway-0338 with HTTP 429. The signature was `rate-limit`, the spec's first rule routed it to the user, and the instance stopped holding its pool slot as a question:

![The escalation dialog of the rate-limited submit of push-gateway__push-gateway-0338: the cause, the graded counts, the run spend, the attempt and the last log line, Waiting for you above the five answers](screenshots/showcase/escalation-eval.png)

The reason line is the whole ledger: the cause, the graded counts (205 verified, 71 partial, 57 failed of the 333 graded), the run spend ($135.50, on pace under the $240 ceiling), the attempt (1 of 3, so a retry costs little) and the last line of the submit log. The person who answers knows what the answer costs before picking one.

Why the user and not the arbiter? Because the answer costs money either way. A retry might clear the limit and might burn the ceiling's last dollars, and the rule book of the spec deliberately refuses to make that call. Infra failures, an oom-evicted pod, a hung run, the arbiter resolves those itself; money failures, rate limits, quota, an expired key, only the payer decides. The rule is one line of YAML, and it is the difference between a run that spends safely and a run that spends quietly.

The answer here was Retry, the limit cleared inside the hour, and the whole 500-instance lane closed with exactly one hand answer on its ledger.

## The ops loop

The lane takes the better part of a day and needs nobody. The loop that keeps it honest has three moving parts, none of them a person.

The cron comes first. Told once in chat, Jarvis creates it with its own tool, and the read-only panel lists what exists, every timer with its one-line description beside its schedule and the full prompt of its fire in its own cell: the check every fifteen minutes, the lane heartbeat; the morning digest, what the payer reads; and the one-shot that closes the matrix, its own line says it fires once and deletes itself:

![The Crons panel of a watched lane, wide enough that every line reads whole: the lane heartbeat, the morning digest, the one-shot close marked once in its own line](screenshots/showcase/crons-panel.png)

The timers live in the server, so they survive agent stops, arbiter resets and restarts. A fire missed while the server was down happens once at the next start, and the schedule resumes from there; the one-shot fires once and is gone. Fifteen minutes, not two, because the check is a report, not a rescue: anything urgent arrives through an escalation, not through a timer.

The standing orders of the run ride the same loop as pins, on the orbit around Jarvis of the watch desk: the Status ask, the freeze check, the digest request, each one a tag on the orbit, one click sends it. What a person asks every day of a run should cost one click, not one sentence. The watch desk keeps the lane's panel and the crons grown in its dock, and the chat below carries the day's story:

![The watch desk: three pins on the orbit around Jarvis, the lane panel and the crons grown in the dock, the green autoscale episode in the chat with the Status pin's turn answered under it](screenshots/showcase/watch-desk.png)

The autoscale is the second part, and the green chat lines are the proof it lived. Every move posts its own green line in the chat, the product's own words: a grow posts the bare move, the first hold of an episode posts its reason, and each change of the action inside the episode posts again, so a hold that turns into a shrink, or a shrink that turns back, is never swallowed. The watch desk shot above carries the day's whole episode in its chat window: the pool grew on its first tick, held all day on the cluster's row, and breathed once through the cluster reload, a shrink, a hold and the grow back when the queue refilled. Only a tick that repeats the announced action logs quietly. Every line names its provenance: the collector, the row, the word. The cyan AUTO tag rides the stepper while autoscale owns it.

![A pipeline panel of an autoscaled pool: the cyan AUTO tag beside the stepper](screenshots/showcase/pipeline-autoscale-panel.png)

A manual nudge suspends the autoscale, the stepper turns amber and the Auto button appears beside it, one click hands the pool back. The suspension is the honest state: a human number and a machine policy should never pretend to be the same number.

![The same pool after a manual change: the stepper turns amber with the Auto button](screenshots/showcase/pipeline-autoscale-manual.png)

The restart is the third part. The machine reboots mid-lane, the way machines do. The event log is the source of truth: a restart rebuilds the pipeline from its events, the items, the attempts, the verdict history, the queue, the pool. The instances that sat at their submit scripts when the box went down need one advance call each, and the arbiter gets the note with the exact call in it.

The fourth part runs itself and is easy to forget until it saves the run: Jarvis's own context resets. A lane of hours fills the coordinating chat past any sane window, so past a soft bound the server waits for a calm moment, asks Jarvis to save its state into the notes folder, then replaces the session with a fresh one seeded from the agent list and the last messages. The reset happens between verdicts, never during one.

![The chat pane of a context past its soft bound: the amber ctx figure in the header with the COMPACT and RESET slots](screenshots/showcase/context-compact.png)

## The finale of the run

The last verdict lands and the goal closes. The one-shot cron fires at nine in the evening, folds the final verdicts and sends the matrix report with `send_report`, the DOCS pill lights, and the reader opens it with the summary still unread behind its dot. The report is three tables, and the tables are the deliverable: the model table, the same harness under every model; the harness table, the same model on every harness; and the per-repo detail of the walked lane. The shot below carries them open in the dialog, every pass rate and dollar figure of the matrix readable in the report itself:

![The Docs dialog at the close of the matrix: the model table and the harness table of the pairs open in the report, the summary still unread behind its amber dot](screenshots/showcase/docs-dialog-report.png)

Four facts close the matrix, and every one is on screen in the report or its summary:

- **The model table spans 49.4 to 71.0 percent under the same harness: Solstice 9.3 at 355 verified of 500, Corvid 8.5 at 342 and 68.4, Pebble 2.4 at 247 and 49.4.** The same harness held for all six, so the table reads as the models alone. Pebble 2.4 ran the cheapest lane, $151.40: the economy is real, and so is its price.
- **The harness table spans 48.6 to 53.6 percent over the same model: Loom at 268 verified, Anvil at 251, Kestrel at 243.** Same model, same 500 instances, only the harness changed, and the counts moved by 25 instances. That spread is why the pair, never the model alone, is the unit of the experiment.
- **Meridian 4.2 verified 42 more instances than Meridian 3.9 under the same harness**, broad across the five repos. Timeseries-db moved the most: its compaction fixes had not landed in time for the Meridian 3.9 lane, which verified 28 of its 82 instances; the Meridian 4.2 build verified 39, a lift of 11, and the per-repo table names the repo instead of burying it in the average.
- **The matrix cost $2,000.40 across the eight lanes, 2,332 verified runs of 4,000, every lane under its own ceiling.** The walked lane's $203.50 sat under its $240 promise. The pass rate counts verified instances only; a partial instance is not a pass.

The report is not a summary of the chat. While the lanes lived, the chat carried counts only, because it was told once to stay flat; the per-instance detail went into the report file, so the reader of the report and the reader of the chat see the same truth without reading the same volume.

One thing outlives the run in the notes folder, where the open items panel tracked the run's promises the whole time:

![The Open items panel: the you badge, the parked reason, the header counts](screenshots/showcase/open-items.png)

The other is the rule book. The run taught things that are true of every future lane, not just this one: a lane is one harness plus one model, and the matrix reads both ways; the harness works the pods, the grade reads the rewards; a rate limit routes to the user, never into a retry loop; an oom-evicted pod reruns into submit and nobody is asked. The arbiter promotes those from the workspace memory into the global rule book with `memory_promote`, and the promote never lands on its own. It waits in the Questions dialog, staged file on screen, Approve and Reject below it, until the user picks one:

![The staged global promote in the Questions dialog: the title, the summary, the proposing workspace, the short rule file, Approve still enabled](screenshots/showcase/memory-promote.png)

One approval, and every workspace from now on runs a lane the way this one ended. Then the workspaces archive, one by one, with their conversations, their spend and their memory folders. Nothing is deleted; an archive restores whole, and the numbers of the matrix live on in the reports and in the promoted rules.

## The map of the run

Every stage of the run, what it used and where the details live:

| Stage | What it used | Where the details are |
| --- | --- | --- |
| The run | One lane per model+harness pair, a full pass over the frozen list | [PIPELINES.md](PIPELINES.md) |
| The desk of the run | The map and its folds, the context shares, the health dot | [USAGE.md](USAGE.md) |
| The workspace and its setup | One workspace per concern, Workspace setup, the board beside the lane | [USAGE.md](USAGE.md) |
| The connection and the squad | The Benchmark gateway, the ceiling above the desk | [CONNECTIONS.md](CONNECTIONS.md) |
| The spec and the launch | Script steps and verdict lines, `escalate.rules`, `arbiter: false`, `pipeline-check`, the auto reload | [PIPELINES.md](PIPELINES.md) |
| Watching the runs | A batch runner source, approved by hash, the Jobs panel, the run logs | [RUNNERS.md](RUNNERS.md) |
| The numbers that steer the pool | The `action` row, `pool_autoscale` and its metric targets, the dependents guard | [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md), [PIPELINES.md](PIPELINES.md#pool-and-autoscale) |
| The results, live | Metric collectors, the Metrics panel cards, the day of history behind every tile | [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md) |
| The one hand answer | Escalation routed by signature, auto-heals, the ledger in the reason | [PIPELINES.md](PIPELINES.md#escalation-caps-and-budget) |
| The ops loop | Crons, autoscale ticks and their chat lines, pins, the restart outcome, the context reset | [USAGE.md](USAGE.md#settings), [PIPELINES.md](PIPELINES.md#restart-and-reset) |
| The finale of the run | The one-shot close, `send_report`, the matrix tables, `memory_promote`, the archive | [USAGE.md](USAGE.md#clickable-files), [NOTES.md](NOTES.md) |

The one-line summary the run earns: run the whole matrix, grade every reward, spend nothing the payer cannot see. Jarvis holds the rest.
