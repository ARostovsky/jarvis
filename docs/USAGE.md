# Using Jarvis

The details behind the [README](../README.md): what the screen shows, controls, safety, costs and the settings. Topics with their own page: [voice input](VOICE.md), [runner sources](RUNNERS.md), [metric collectors](METRIC-COLLECTORS.md), [pipelines](PIPELINES.md), [notes](NOTES.md), [Telegram](TELEGRAM.md) and [the harness](HARNESS.md). For internals see [ARCHITECTURE.md](ARCHITECTURE.md).

## Contents

- [What you see](#what-you-see): map, log, approvals, controls, pins, big teams, voice input (short), connections, status dot, notes folder, workspace setup, panels and jobs, open items
- [Safety](#safety)
- [Costs](#costs)
- [Settings](#settings)

## What you see

### The map

Jarvis is in the center, agents around it. Each tab is a separate workspace: its own Jarvis, team and history. The tab bar spans the full width; the dot at the bottom left is the Claude health dot (below).

![Jarvis in the center, agents around it, Jarvis's chat on the right](screenshots/hero.png)

| Color | Meaning |
|-------|---------|
| Cyan, bright | Working right now |
| Dim | Idle, waiting for the next message |
| Amber | Waiting for your approval |
| Red | Something went wrong |
| Gray | Stopped |

### Log and chat

- Click a circle to open its log: task, messages, tool calls, cost per step.
- A long log shows its last 300 lines; **▲ N earlier lines** at the top shows the rest (nothing is deleted). An agent's log loads when you open it, so switching to a workspace with hundreds of agents stays fast. Switching workspace opens the Jarvis chat at once with a "loading…" line, until the new log arrives.
- Give goals in Jarvis's chat. Other agents' inputs are locked; double-click one to write anyway.

![An agent's log: the task, messages to its helpers, a board note, the cost](screenshots/agent.png)

### Approvals

- Agents run in Claude Code's `auto` mode. Only actions its classifier cannot decide show up as a card.
- Read the command, press ALLOW or DENY. The agent waits.

![An approval card: the tests agent wants to run a shell command](screenshots/approve.png)

### Controls

- Drag a tab left or right to reorder workspaces; the order is kept across restarts.
- Jarvis in one workspace can message Jarvis in another (`tell_workspace`, e.g. a heads-up about a shared branch). Messages are urgent by default and wake an idle target; a reply to an urgent message is urgent too. With `urgent: false` an idle one is not woken: its tab shows a count of unread messages, and they arrive with its next turn. A wake happens only if the target is idle (a stopped one stays stopped; the reply says which targets were not woken). To stop endless ping-pong, one Jarvis wakes the same one at most 4 times in 5 minutes, and two Jarvises wake each other at most 6 times in total until you write to one of them; further urgent messages are only queued and read at the recipient's next turn.
- A workspace's Jarvis can start another workspace with a task (`create_workspace`). Use it when you ask a workspace to hand a separate task to a new one. The new workspace gets the same project (unless another is given), notes folder (for another project the one last used with it, else the creator's; with its own subfolder `workspaces/<id>/` in it) and Jarvis setup, and sees only the task text, so the task must be self-contained. The creating workspace keeps running. Refused while working on a message from another workspace, and after 3 creations until you write to it again.
- Right-click an agent, Jarvis or a tab: model, effort, stop, delete, hide, rename, archive.

![Right-click menu on the frontend agent: Open log, Model, Effort, Hide, Stop, Delete agent](screenshots/menu.png)

### Pins

![Three pins on the orbit around Jarvis; the Status pin has just been sent](screenshots/pins.png)

Pins are messages you send to Jarvis often. A dotted orbit around the Jarvis circle carries one small tag per pin; tags are dimmed until you point at them (the pointer in the area of one side lights up that side, the tag under it a bit more). It stays on Jarvis whichever agent you select and whether the chat is open or not. The orbit moves and zooms with the map; when you zoom far out the tags stop shrinking at a readable size.

- Click a tag to send its text to Jarvis at once. The tag flashes and a beam runs to the circle. Your draft in the chat input and the selected agent stay as they are, and a busy Jarvis queues the message like any other.
- Hover the tags of a side (or tab into them) to light them up; the **+ PIN** tag shows only then, below the last tag (not at all once the list holds 12 pins); a new pin joins the side the tag was on. It opens a dialog: the text (sent as written, line breaks included, up to 4000 characters) and an optional label (up to 40 characters) that is shown on the tag instead of the first line of the text. Hover a tag for the full text.
- Drag a tag to move it: up or down within its side, or across to the other side of the circle. The place is saved with the pin. Agents, the chat panel and the window do not shift them. The rows of a side re-centre on the circle when you add or delete a pin there, and the tags grow with the zoom only when the map is zoomed far out (they keep a readable size).
- Right-click a tag for **Edit…**, **Move up**, **Move down**, **Move to the other side** and **Delete**.
- Pins are per project: every workspace on the same project folder shows the same list (up to 12 pins; at the limit the **+ PIN** tag is gone), another project has its own, and a new project starts empty. A workspace without a project uses one global list. Switching workspace swaps the tags. The lists live in `$XDG_CONFIG_HOME/jarvis/pins.json`.

### Big teams

- Every agent ends its report with a `VERDICT: verified`, `partial` or `failed` line; Jarvis routes on it. A small task goes straight to one agent, a large or unclear goal gets a planner agent first.
- A lead folds its helpers into a `+N` badge while none of them works.
- Only agents Jarvis starts as leads (for a large multi-part area) can hire helpers; other agents work alone. A lead shows as running until its helpers are done, then reports to Jarvis once (a restart in between loses that report).
- Jarvis hides agents that were idle over 10 minutes once it has more than 8. Right-click Jarvis for **Hide idle agents** or **Show all agents**.

![A big team: two leads folded into +6 and +5, and Jarvis hiding 10 idle agents](screenshots/fold.png)

### Voice input (optional)

Off by default. A mic button next to SEND turns speech into text with a local Whisper model; hold it (or `Ctrl+Space` in the input box, or `Alt+V`), speak and release to send. Setup, controls, the vocabulary and every setting are in [VOICE.md](VOICE.md).

### Connections

**Connections…** (gear menu ⚙, top right) lists how agents reach an LLM: **Anthropic login** (built in, the default) and gateways you add, for example a company LiteLLM. **ADD CONNECTION** asks for a name, the base URL of the gateway (a trailing `/` or `/v1` is removed), the API key and the model name the gateway serves for each of haiku, sonnet and opus. A new form starts with suggested Claude model ids as real values (selected when you focus a field: type to replace); an edit shows what is stored. **TEST CONNECTION** sends a 1-token request per model to the gateway with the values in the form and saves nothing (an empty key field on an edit uses the stored key); the result lists each model as OK or FAIL with the error. **SAVE** stores the form. **SET AS DEFAULT** makes workspaces without their own choice use it; after a confirmation their agents stop and start new sessions without their earlier conversation. Changing the base URL of a connection in use asks the same. The API key is required. On edit, an empty key field keeps the stored key. Claude Code officially supports only Claude-named models through a gateway; other names may work, with no guarantee.

The New workspace form has a **Connection** dropdown; the label `via <name>` at the bottom left shows the connection of the open workspace and opens the same choice as the tab menu entry `Connection…`. Changing it stops all agents of the workspace and starts new sessions without their earlier conversation (the files stay); Jarvis never continues a conversation under another provider. A connection that a workspace uses cannot be deleted. Keys are stored in `~/.config/jarvis/connections.json` (readable only by you) and are never sent to the browser again; the list shows only the last 4 characters. A connection that only archived workspaces name can be deleted (restoring such a workspace makes it follow the default).

With a gateway as default, the health dot checks the gateway; its tooltip still shows the status.claude.com level, which does not matter for workspaces that use the gateway.

### Claude health dot

The dot at the bottom left shows whether your Claude access works: green the last agent run succeeded, amber slow, rate limited or a degraded Claude API or Claude Code on the status page, red auth (including an invalid API key), network or server (5xx) failure or a partial outage there, dark red a major outage there, grey unknown (nothing has run yet; the status page alone never turns it green). Bad prompts, tool errors and aborted runs do not change it. With no run for 10 minutes and the page open, Jarvis sends one tiny Haiku request to check. Hover for your last outcome (age, latency, error type) and the Anthropic status page text with all open incidents (only the Claude API and Claude Code components color the dot, other incidents are info); click to open status.claude.com. It is global, not per workspace.

### Notes folder

A workspace can point at a persistent markdown folder, shareable between workspaces. Set it in the **+** dialog or the tab's right-click menu (`Notes folder…`). Jarvis keeps it up to date and commits it to git after each turn. Layout, open items, commits, archiving and everything else: [NOTES.md](NOTES.md).

### Workspace setup

Right-click a workspace tab for its menu: **Rename**, **Workspace setup…**, **Notes folder…**, **Connection…**, **Stop all agents** and, below a line, **Archive workspace**. The menu opens below the tab, never over it. The gear at the top right holds the global dialogs instead: **Archived workspaces…**, **Runners…**, **Metric collectors…** and **Connections…**.

**Workspace setup…** opens one dialog with a tab per concern of that workspace: **Runners** and **Metric collectors** (which ones this workspace may use, and their settings; the same views as the gear-menu dialogs), **Metrics** (which metrics show, the order of the cards and their tiles, graphs by default) and **Cost ceiling**. Each tab saves alone: **Cancel** reverts only the active tab, **Save tab** saves only it and the dialog stays open, and a tab with unsaved changes carries a warn dot on its label. Closing the dialog with unsaved changes in any tab asks once and lists the tabs. The dialog always follows the workspace it was opened from, also when you open it from a background tab; when that workspace goes away (archived), it closes by itself.

### Panels and jobs

Panels are pinned blocks above Jarvis's chat. They show only while Jarvis (the center circle) is selected and at least one panel has something to show.

![The panel zones: the Jobs table, the Metrics tiles and a pipeline above Jarvis's chat](screenshots/panels.png)

- **Jobs** lists long jobs: CI runs, training, deploys. A job is a row with a state edge (failed red, waiting amber, running cyan, done dim), its label, id (a link when the runner source gives one), step, progress, time running and, when the runner source has it, the cost as `$12.40` (hover shows `Cost as of 14:05`). A field the runner source does not return is not shown at all, never as a placeholder.
- Rows sort: failed first, then running, waiting and queued, the ended ones last; the most recent change first inside each group. Drag a row to put it where you want; the order is kept per workspace and **Reset order** brings the sort back. A failed row stays highlighted even under your own order.
- A finished row stays until you press **×** on it or **Clear done**. **↻** checks now (the button shows only while the section is open). Rows that Jarvis cannot refresh (runner source failed, disabled or changed) are dimmed; the runner filter names the reason.
- Each panel has a header with its summary as count chips (`1 failed`, `2 running`, `1 done`; hover lists every count), and a fold arrow. Folding and hiding are kept per workspace in your browser, except the Metrics switch, which Jarvis keeps per workspace on the server (a new workspace of a project starts with the layout you last used there). Hide or show a panel in **VIEW**, group **Panels**. A Jobs panel with nothing running or failed starts folded.
- An open panel is a zone: it scrolls its own rows with the mouse wheel behind its opaque header, a fade at the bottom marks that more rows are below, and a divider under the zone sets its height. Drag the divider: the height snaps to whole rows and a tooltip near the pointer counts them; double-click the divider to go back to the automatic height (all rows, capped per panel: Jobs 8 rows, a pipeline 6, Metrics two tile rows or ten list rows). The height is kept per panel and workspace in your browser. If the panels together are taller than the window, the stack never scrolls: the bottom-most zone shrinks first, never below two rows, and the chat always keeps room (about 160 px).
  In a wide panel, rows form one table: each column starts at the same x in every row, and the Jobs zone scrolls sideways when the columns need more room (nothing stays pinned). Drag the right edge of any column to set its width for all rows (from 40px up to 60% of the panel); double-click the edge to reset. These widths are kept the same way, also when you switch to another workspace and back. A header row names the columns: drag a name to another place (a line shows where it lands) to move the whole column, or press Alt+Left or Alt+Right on a focused name; Escape cancels a drag and a double-click on a name restores the default order. The order is kept per panel in the browser. A column no row fills is hidden by default until a row fills it. The ⋮ button at the right end of the header lists the columns with a checkbox each: untick one to hide it (the title column, Job or Ticket, is always shown; the button badge counts the hidden columns that some row fills, so an empty hidden column gives no badge). Until you tick or untick a column, the Jobs and pipeline panels show a column only while some row has a value in it (an empty column is unticked, and is shown when data arrives and hidden again when it empties); after your first toggle, your list stays as you left it; `Reset columns` restores order, widths and hidden columns of that panel. Hidden columns are kept per panel in the browser and apply to the wide layout only.
- The tab shows a badge for Jobs: `✕2` failed, `⚠` stale, `◐1` waiting, `▶3` running. With nothing failed, stale, waiting or running there is no badge.
- **Runner filter.** All jobs of the workspace sit in one flat list with a Runner column. The `Runner: All runners, 11 jobs` button in the section header opens a list with `All runners` and one entry per runner (name, mode, job count, and `stale` or `N failed` chips when they apply); picking one shows only its rows, and the choice is kept per workspace in your browser. Runners are added to a workspace in the **Runners** tab of **Workspace setup**, not in the panel. With one runner selected, a thin banner above the list names why it is stale or failed; with `All runners` there is no banner (the chips carry the state).
- **Who watches.** Jarvis puts a job on the panel with `watch_runners` right after it starts the job, then Jarvis starts one runner of that runner source for the job and checks it every minute or so. The runners of one runner source share one request queue, so one service is not flooded; in **Runners…** the Settings tab of a runner sets how often Jarvis asks it (**Poll every**) and how many runs keep their log (**Keep logs**), and the global dialog also sets the queue tick of its type. A runner is either a program that runs on each check (oneshot) or one that keeps running and answers when asked (daemon; it can survive a restart of Jarvis). Nothing asks a model: a check costs no tokens. Jarvis gets one batched message per check round that lists every job that changed state, and a stopped Jarvis gets it with your next message. Cost and other slow numbers are fetched less often (default every 30 minutes).
- **Cancel.** A runner source whose manifest has a `cancel` member can also cancel a job. Jarvis does it only when you ask (or a pipeline rule you wrote asks), never on its own and never in a poll. Its approval card says "Can cancel jobs" with the command.
- **Runner sources** are small scripts that you approve once. When a job has no runner source and someone keeps checking it by hand, and the workspace has a notes folder, Jarvis offers to build one (it asks once per kind of job and records your answer in `runners.md` in the notes folder). A new runner source appears as an approval card with its manifest, files and test report; **Approve** stays off until the files are shown on the card, and pins those exact files, so a later change stops the runner source until you approve again. Without a notes folder Jarvis cannot build runner sources and tells you to set one. **Runners…** (gear menu ⚙; the gear shows an amber dot and the count in its tooltip while proposals wait) is one master-detail list of all runner sources: each row with its state chip and description, and a detail pane with the facts (mode, timeout, restart policy, approval date, folder), the code of the selected row (**Approve** turns on once the files are shown) and, in the workspace scope, the **Enabled in this workspace** switch; the global dialog has the **Disabled everywhere** switch instead, which turns a runner source off in every workspace at once. A runner source can set `"screenshot": "screenshot.png"` in its manifest (a png, webp or jpg of at most 1 MB inside its folder, no symlink or `..`) and Jarvis shows it in the detail pane; a bad value is ignored with a warning and does not affect the runner source, and the picture file is hashed like any other file of the runner source, so changing it after approval stops the runner source until you approve again. The **Runners** tab of **Workspace setup** (tab menu) picks which runner sources one workspace may use; no choice means all approved ones. Contract, safety rules and how to write one: [RUNNERS.md](RUNNERS.md).
- A runner source runs on your machine with your rights, outside the agent permission checks. Approve only what you read.
- **Metrics** shows the numbers and verdicts of systems you want to keep an eye on (a cluster, a web service) as one card per metric collector: values with a graph of the last 24 hours, text values as colored chips. A card that is fresh shows the time of the last good poll in the normal text color; a stale one (no good poll for 3 intervals, or the files changed since you approved) shows it in amber and a failed one (the last poll failed) in red, with `just now` or the age and the reason or error under the name; the last values stay, dimmed. **Graphs** hides the graphs. The panel is off by default: tick Metrics under Panels in **VIEW**. Under it, one box per collector hides or shows that collector in this workspace only, and **Group headers** shows the group titles in the cards (off by default, per workspace). The **Metrics** tab of **Workspace setup** chooses which metrics show: one checkbox per metric, a search across every collector, **Show all**, **Reset defaults** and **Reset order**; a metric a script marks `always` has no checkbox and cannot be hidden, and an off-by-default one says `the collector says off`. Drag a card by the dotted grip in its header, or a tile or row by its body, to put it where you want it (a drop mark shows where it lands); on a focused grip, `Alt`+arrow keys move it one place. The whole layout (panel switch, hidden collectors, shown metrics, order, group headers, graphs) is kept per workspace by Jarvis, not in your browser: it survives a restart and a fresh browser profile, and a new workspace of a project starts with the layout you last used there. New metrics and collectors go after the ones you ordered, and **Reset order** in the Metrics tab of Workspace setup brings back the order of the scripts. With group headers on, a metric stays under its own header and moves only within it. Metric collectors are approved like runner sources, in **Metric collectors…** (gear menu; the **Metric collectors** tab of **Workspace setup** picks which ones a workspace may use); the contract is in [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md). The tab badge shows `✕N` for failed collectors, else `⚠` for stale ones; it counts all collectors the workspace allows, also those you hid in the panel.
- **Pipeline.** Each running pipeline gets its own panel section: its items, a Pause/Resume button and a pool stepper. Click the section header to open the Pipelines dialog, one overlay with the whole pipeline (the step overview, the items, the queue, the escalations) and the spec catalog with a Start button. An escalation routed to you shows answer buttons there. Everything about pipelines: [PIPELINES.md](PIPELINES.md). Turn them off with `enabled: false` in `pipelines.json` (see Settings); there is no env flag.
- Turn it all off with `enabled: false` in `metric-collectors.json` (see Settings); there is no env flag for the Metrics panel.

<!-- screenshot TBD: The Runners dialog: one master-detail list of all runner sources, github-prs selected with its Settings tab, code and facts -->

### Open items

With a notes folder, the read-only **Open items** panel shows the workspace's `open-items.md` above the chat. Tell Jarvis in chat that an item is done and it edits the file. Details: [NOTES.md](NOTES.md#open-items). Turn it off with `JARVIS_OPEN_ITEMS=0` (see Settings).

### Code blocks

- Every fenced code block in the chat has a **Copy** button at its top right (shown on hover or keyboard focus, always on touch screens). One click copies the whole block.

### Clickable files

- An absolute path in a chat message (also inside `` `code` ``, not in fenced blocks or URLs) that ends in `png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`, `pdf`, `txt`, `md`, `log`, `json`, `ts`, `tsx`, `js`, `mjs`, `css`, `html`, `yml`, `yaml`, `toml` or `py` is a link. A relative path (`src/server.ts`, `README.md`, with an optional `:123` or `:123:4` that is ignored) is a link only when it resolves to an existing file, looked up in this order: the workspace's project folder, its notes folder, the notes root, the agents' worktrees; the first match wins and no match stays plain text. A bare name such as `foo.ts` matches only at the top of one of those folders. A plain click opens the file in the system default program (`xdg-open`; `open` on macOS): image viewer, text editor, PDF reader. A brief note says "opened in system viewer"; an error shows as a message. The link keeps its address, so middle-click or ctrl-click still opens the file in a browser tab, served read-only by Jarvis (`GET /local-file?path=`). Jarvis runs on your machine, so the program opens there.
- Only files below these folders open: `/tmp`, `~/Pictures`, `~/Downloads`, `~/Documents`, `~/.local/share/jarvis` (or `$XDG_DATA_HOME/jarvis`) and `~/IdeaProjects`. `JARVIS_FILE_ROOTS` (colon-separated) replaces the list. Opening uses the same rules and the same file types as the browser tab: images, `pdf`, `txt`, `md`, `log`, `json`. Scripts, executables, `.desktop`, `.AppImage` and unknown types never open. `html` and `svg` files open in a browser tab (html as plain text, svg sandboxed), never in the system viewer. At most 10 opens per 10 seconds.
- Screenshots and mockups that Jarvis makes for you go into a `shared/` folder of the workspace: `<notes folder>/workspaces/<workspace id>/shared/` when the workspace has a notes folder (notes are committed to git, so large images add to that repo), else in the workspace's data folder. Jarvis names them in chat as links.
- Never served, whatever the folder: anything below a dot folder (`.ssh`, `.git`, `.config`, ...), names that look secret (`secret`, `password`, `token`, `credential`, `.env`, `.pem`, `.key`, ...), symlinks that leave the folders, directories and files over 20 MB. Jarvis answers 404 for all of these, so a denied file looks like a missing one.
- SVG opens in a sandbox: its scripts do not run.

## Safety

- **Your project folder is never edited directly** when it is a git repo. Each agent works in its own git worktree on branch `jarvis/<agent-id>`. You review and merge. When an agent is stopped or its workspace is archived, its worktree and branch are removed if the branch is merged into `main` (or has no commits) and the worktree has no uncommitted changes; anything else is kept and listed.
- **Nothing is lost silently.** Deleting an agent with unsaved changes asks you to commit or discard them. It also names the files no commit keeps, which can only be discarded: files your `.gitignore` ignores (`.env`, `node_modules`), and all files of an agent that works outside git. Archiving refuses while agents work, and commits unsaved work first. Ignored files move into the archive with the workspace and come back on restore; one the restored branch now has a file for stays parked, and deleting the agent names it. Jarvis never deletes agent branches.
- **Conflicts are flagged early.** When an agent's turn ends with a new commit, Jarvis trial-merges its branch with `main` and with the branches of the other live agents of the same repo. On a conflict, Jarvis gets a message naming both agents or branches and the conflicting files, and decides: let one agent rebase, split the files, or ignore it. The check changes no branch, worktree or file, resolves nothing and stops nobody. It sees a conflict only once the work is committed, and does not see semantic conflicts that merge cleanly (a renamed function and a new caller of the old name).
- **Agents cannot run code through Jarvis's own git.** Jarvis takes the git dir from your repo, not from the worktree's `.git` file, which an agent could replace. Repos nested in a worktree are not looked into.
- **Archive, not delete.** Closing a workspace archives it (also the last one: zero workspaces is fine and shows the empty screen), and you can restore it with all conversations. Agents whose branch you have since merged and deleted come back without a workdir; delete them. If a branch is checked out somewhere else, the restore fails with that error and the workspace stays in the archive. Permanent delete works only in the archive and asks you to type the workspace name.
- **Local only.** The web UI listens on `127.0.0.1` and rejects requests from other websites.
- **Restarts are safe.** Every event is written to disk. After a restart the map, logs and costs return, and agents continue on the next message.

## Costs

- Every agent is a separate Claude session. Each panel shows its cost and **Σ**, the total with its helpers.
- The workspace tab shows the full spend of the workspace, including stopped agents and agents you deleted.
- Jarvis picks the cheapest fitting model (`haiku`, `sonnet`, `opus`). You can change it.
- Long context costs more. Press **COMPACT** to summarize. When a helper's context passes 200k tokens or its cost passes $10, its lead (or Jarvis) is told, and can restart it with a summary. Nothing is stopped automatically.
- Jarvis's own context is reset automatically. Past 150k tokens, at a calm moment (no agent of the workspace runs or waits), or past 200k tokens regardless, always after a quiet second following one of its results, the server first asks it to update its `status.md`, `open-items.md` and journal in its workspace folder of the notes folder (one save-notes turn; skipped without a notes folder), then ends the session and starts a fresh one in the same workspace. The fresh session gets a seed: the agent list, its last message and the messages it may not have handled. Both bounds are capped at 0.6 × the model's context window once that is known (so on a 200k window both act at 120k). A fresh session that starts large cannot reset again until it has grown 50k beyond its first turn. Workspace, agents, board and log are untouched; the log shows a compaction marked `reset`. The RESET button next to COMPACT in Jarvis's panel is a direct order: it resets whatever the size, and the save turn cannot stop it (Jarvis is told you ordered the reset and must not argue; if that turn fails or runs past 2 minutes, the session is replaced anyway). The confirmation depends on the notes folder: with one, Jarvis saves its state there first (editing shared project files carefully, as other workspaces may use the same folder); without one nothing is saved, only a short summary (agents, last message, pending messages) survives and the decisions of the chat are lost, so use COMPACT instead. The button is hidden while Jarvis works; a running turn is never interrupted. COMPACT is unchanged.

## Settings

`jarvis start` and `jarvis restart` print whether voice input and the Telegram bridge are on and where each setting came from. Details: [VOICE.md](VOICE.md#configuration), [TELEGRAM.md](TELEGRAM.md#start-with-jarvis).

All optional. Set as environment variables before `jarvis` or `npm start`:

| Variable | Default | What it does |
|----------|---------|--------------|
| `PORT` | `7777` | Web UI port |
| `JARVIS_AGENT_MODEL` | `sonnet` | Default model for new agents |
| `JARVIS_AGENT_EFFORT` | `medium` | Default agent effort (`low` ... `max`) |
| `JARVIS_LEAD_MAX_EFFORT` | `medium` | Top effort a lead may give its sub-agents; a lead also cannot give them a higher model than its own |
| `JARVIS_ARBITER_MODEL` | `sonnet` | Jarvis model |
| `JARVIS_ARBITER_EFFORT` | `medium` | Jarvis effort |
| `JARVIS_PERMISSION_MODE` | `auto` | `auto`, `acceptEdits`, `default`, ... |
| `JARVIS_PLUGINS` | `caveman@caveman,ponytail@ponytail,frontend-design@claude-plugins-official,code-simplifier@claude-plugins-official,code-review@claude-plugins-official,claude-md-management@claude-plugins-official` | Claude Code plugins agents load (comma-separated; empty = none; missing ones are skipped) |
| `JARVIS_STATUS_URL` | `https://status.claude.com/api/v2/summary.json` | Statuspage JSON behind the status dot (override only for tests) |
| `JARVIS_RESET_SOFT_TOKENS` | `150000` | Jarvis context size that triggers a reset at a calm moment; `0` turns off the soft bound |
| `JARVIS_RESET_HARD_TOKENS` | `200000` | Jarvis context size that triggers a reset at its next result; `0` turns off automatic reset entirely |
| `JARVIS_WORKSPACE_COST_CEILING_USD` | `50` | Default spend ceiling per workspace, all agents together. A workspace can have its own ceiling that wins over this value (see below). At 80% Jarvis gets one warning; at 100% new agents are refused (`spawn_agent`, pipeline spawns) with an error that names the total and this setting; a pipeline then pauses with an `ESCALATE:` line (its note holds the exact `pipeline_advance` call) and continues once the arbiter resumes it and repeats that call. It limits only new agents: agents that already exist keep spending, including pipeline pool agents given the next item, replies to `send_to_agent` and reports that wake a parent. Nothing is stopped. `0` turns it off; a value that is not a number >= 0 is ignored with a warning and 50 applies. Read at start: raise the default and restart, or give the workspace its own ceiling, which needs no restart. Spend counts at each result, so a turn in progress is not yet in the total |
| `JARVIS_RESET_SAVE_TIMEOUT_MS` | `120000` | Longest the RESET button waits for Jarvis to save its notes before it resets anyway |
| `JARVIS_CLAUDE_PATH` | `claude` on `PATH` | Claude Code binary sessions run. Default is the first executable `claude` on `PATH` (the auto-updating install), picked up again at each session start. It falls back to the build bundled in the SDK package when none is found, when `claude --version` fails, or when it is older than the bundled one. `bundled` forces the bundled build (escape hatch); the choice is logged at startup |
| `JARVIS_PLAYWRIGHT` | `1` | Headless browser for each agent; `headed` shows windows; `0` turns it off |
| `XDG_DATA_HOME` | `~/.local/share` | Data folder. `jarvis/runners.json` in it is the runners config, created with defaults on first start: `enabled: false` turns off the Jobs panel (no polling, no jobs tools or prompt text for Jarvis); `paths.sourcesDir` is the folder with runner sources, one subfolder each; `limits` bounds polls, timeouts and process counts. `jarvis/metric-collectors.json` follows the same pattern for the Metrics panel: `enabled: false` turns it off (no polling, no metrics tools or prompt text for Jarvis). `jarvis/pipelines.json` does the same for pipelines ([PIPELINES.md](PIPELINES.md#settings)): `enabled: false` turns them off, `limits.maxPool` bounds the pool of every pipeline, and the spec files live per workspace in `workspaces/<id>/pipelines/`. Restart Jarvis after editing any of these files; a must-have setting that is missing or invalid stops the server with a message |
| `JARVIS_OPEN_CMD` | `xdg-open` (`open` on macOS) | Program that opens a clicked file; it gets the real path as its only argument (tests use a stub) |
| `JARVIS_FILE_ROOTS` | `/tmp`, `~/Pictures`, `~/Downloads`, `~/Documents`, `~/.local/share/jarvis` (or `$XDG_DATA_HOME/jarvis`), `~/IdeaProjects` | Colon-separated folders whose files chat links may open (see Clickable files) |
| `JARVIS_OPEN_ITEMS` | `1` | `0` turns off the Open items panel and its prompt text |
| `JARVIS_AGENT_MAX_TURNS` | `1000` | Turn limit of each coding-agent session; `0` = none ([HARNESS.md](HARNESS.md#session-limits)) |
| `JARVIS_AGENT_MAX_BUDGET_USD` | `50` | Spend limit of each coding-agent session, counted over the whole session; `0` = none |
| `JARVIS_VERIFY_GATE` | unset | JSON object from repo path to a shell command that runs when an agent reports `VERDICT: verified` ([HARNESS.md](HARNESS.md#gate)); overrides `<notes>/gate` |
| `JARVIS_VERIFY_GATE_TIMEOUT_S` | `600` | Time limit of a gate command |
| `JARVIS_SLOW_EXEC_MS` | `500` | A git call or turn-end step slower than this many ms is logged to `server.log` as `slow ...` |
| `JARVIS_SLOW_REQUEST_MS` | `500` | An HTTP request slower than this many ms is logged as `slow request ...` |
| `JARVIS_LAG_MS` | `250` | An event-loop stall longer than this many ms is logged as `event loop lag ...` |
| `JARVIS_LIMIT_CPU`, `JARVIS_LIMIT_MEMORY`, `JARVIS_LIMIT_MEMORY_MAX`, `JARVIS_LIMIT_SWAP_MAX`, `JARVIS_LIMIT_TASKS` | unset (off) | Resource limits for the whole daemon and its agents, see [Resource limits](#resource-limits) |
| `JARVIS_TELEGRAM` | unset (off) | `1` starts the Telegram bridge with Jarvis; off by default. Other values and the env file: [TELEGRAM.md](TELEGRAM.md#start-with-jarvis) |
| `JARVIS_VOICE`, `JARVIS_VOICE_*` | unset (off) | Voice input (`1`, or `cpu` for CPU mode; off by default) and its tuning. All variables are in [VOICE.md](VOICE.md#configuration) |

**Cost ceiling of a workspace.** Set it in the create dialog (field "Cost ceiling (USD)") or later in the **Cost ceiling** tab of **Workspace setup** (right-click the tab); the **Save tab** button of that tab applies it. Empty means the default above, `0` means no ceiling, anything else must be a number >= 0. A change takes effect at once, without a restart: the next spawn check uses it, and if the total is then below 80% of the new value the 80% warning arms again. The value belongs to the workspace and survives a restart. A tab shows nothing extra below 80%; from 80% it carries an amber badge with the percent (`84%`), from 100% a red one (`100%`). Hover the tab for the exact amounts (`$3.72 / $50`, or `$3.72, no ceiling`). In the Jarvis panel header the sum of all agents carries the ceiling: `$1.80 (Σ $10.61 / $50)`, amber from 80% and red from 100%. When only Jarvis itself has spent, there is no sum to show and the header reads `$1.80 / $50` (the same colours). Without a ceiling it stays `$1.80 (Σ $10.61)`. The `create_workspace` tool and `POST /workspaces` take an optional `ceiling`.

**Width of the chat panel.** The chat panel is 440 px wide by default. You can drag its edge wider but not narrower. In a window narrower than about 472 px the panel overlays the window at the window width instead of shrinking further. Its header keeps the name and the buttons on one row and the info items (model, effort, cost, context) below; a long line wraps between items, never inside one.

Data lives in `~/.local/share/jarvis/` (or `$XDG_DATA_HOME/jarvis`), never in this repo.

## Resource limits

Off by default; Jarvis has no built-in numbers. Set any of these in the shell or in `~/.config/jarvis/env` and `jarvis start` runs the daemon (and so every agent below it) in a systemd user scope in `jarvis.slice`:

```
JARVIS_LIMIT_CPU=85%          # percent of all CPUs, above 0 and up to 100 (85% of 8 CPUs = CPUQuota=680%)
JARVIS_LIMIT_MEMORY=80%       # MemoryHigh: percent of RAM, or a size like 44G (suffix K, M, G or T in upper case); above it the group is throttled
JARVIS_LIMIT_MEMORY_MAX=90%   # MemoryMax: hard limit, the kernel OOM-kills in the group above it
JARVIS_LIMIT_SWAP_MAX=2G      # MemorySwapMax
JARVIS_LIMIT_TASKS=4096       # TasksMax: processes and threads
```

Before the start Jarvis tries the same `systemd-run --user` call with `true`. When that fails (no Linux, no systemd user session, or systemd rejects a value) or a value is invalid, Jarvis starts without limits and `jarvis start` prints one `limits skipped: ...` line with the reason. Limits are fixed when the daemon starts: change them, then run `jarvis restart` (which keeps them). Restarting the daemon any other way starts it without limits.