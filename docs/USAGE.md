# Using Jarvis

The details behind the [README](../README.md): what the screen shows, the controls, safety, costs and the settings. Topics with their own page: [voice input](VOICE.md), [runner sources](RUNNERS.md), [metric collectors](METRIC-COLLECTORS.md), [pipelines](PIPELINES.md), [notes](NOTES.md), [Telegram](TELEGRAM.md), [the harness](HARNESS.md) and [connections and squads](CONNECTIONS.md). For internals see [ARCHITECTURE.md](ARCHITECTURE.md).

Contents:

- [What you see](#what-you-see)
- [Safety](#safety)
- [Costs](#costs)
- [Agent memory](#agent-memory)
- [Settings](#settings)
- [Resource limits](#resource-limits)

## What you see

### The map

Jarvis is in the center, agents around it. Each tab is a separate workspace: its own Jarvis, team and history. The tab bar spans the full width; the dot at the bottom left is the health dot (below).

![Jarvis in the center, agents around it, Jarvis's chat on the right](screenshots/hero.png)

| Color | Meaning |
|-------|---------|
| Cyan, bright | Working right now |
| Dim | Idle, waiting for the next message |
| Amber | Waiting for you: an approval or a question |
| Cyan, dashed ring | Parked: its background command is still running, you owe nothing; it wakes on its own when the command ends. Its workspace tab shows a hollow cyan bead |
| Red | Something went wrong |
| Gray | Stopped |

### Log and chat

- Click a circle to open its log: task, messages, tool calls with their wall time, cost per step.
- Above the log sits the agent's card: uniform collapsible rows, all closed until you click a label. **System prompt** opens the full prompt exactly as it was sent to the model, the role prompt and the whole wrapper around it, untruncated; **Task** holds the task text, **Working folder** the folder the agent works in. A row whose fact is missing is not shown at all, except the prompt row: every agent runs on a system prompt, so it always shows. Jarvis's own card has **System prompt** and **Working folder** only.
- A long log shows its last 300 lines; **▲ N earlier lines** at the top shows the rest. Nothing is deleted.
- A finished report shows only its header line (agent, verdict, size) with an **unfold full text** link: the click grows the whole report below the line, rendered as markdown with its own scrollbar, and **fold** collapses it back. The same link on a cut outgoing message grows the whole message. No preview text clutters the chat.
- An agent's log loads when you open it, so switching to a workspace with hundreds of agents stays fast.
- Switching workspace opens the Jarvis chat at once with a "loading…" line, until the new log arrives.
- Give goals in Jarvis's chat. Other agents' inputs are locked; double-click one to write anyway.
- Line colors tell speakers apart: your words and their outgoing mirrors amber, agent speech the normal text color, tool calls muted, reports tan, board notes violet, pipeline notices green, other server notices (gate markers, disk warnings, restart notes) gray italic, and a failed turn's result line or a crashed session's `session ended` line red.

![An agent's log: the task, messages to its helpers, a board note, the cost](screenshots/agent.png)

![An agent's tool calls: the Read of the fixture and the Bash rerun, each with its wall time](screenshots/agent-tools.png)

Tool calls are off by default. The shot above shows a log with the VIEW menu's **Tool calls** toggle turned on; the wall times ride the same lines only after you enable them. A tool call with a big input stays one capped line with an **unfold full text** link: the click grows the input as a pretty JSON tree below the line, where every heavy value starts folded to a one-line counter and a click opens one level at a time. The VIEW menu reads in three groups (Agent lines, Chat details, Panels); its **Pipeline notices** row appears only in a workspace that has pipelines and hides the autoscale pool chat lines, off by default.

### Approvals

- Agents run in Claude Code's `auto` mode. Only actions its classifier cannot decide show up: permission prompts, the agent's questions and memory promotes arrive in the Questions dialog.
- Each one opens on its own as it arrives, over the chat without blocking it; one that arrives while the dialog is already open only adds its tab. The Questions pill above the bottom-left corner lines holds everything while the dialog is closed: a count, and an amber dot while something was never opened. Click the pill to open the dialog on the first unseen item; the numbered rail on its left switches between the waiting items. The chevron beside the dialog's close cross docks everything back to the pill, like Esc.
- Read the command, press ALLOW or DENY; for a question pick an option, type your own or add a note. The agent waits.

![A permission pane in the Questions dialog: the tests agent wants to run a shell command, ALLOW and DENY below it](screenshots/approve.png)

An agent can also propose a runner source or a metric collector for you to approve: the card lists its files, and the same review pane lives in the Runners and Metric collectors dialogs. A collector a pipeline's autoscale ticks on carries a "N pipelines" chip and a warning bar before you decide. The approval pins the approved files: whatever changes afterwards shows the source or collector as changed and off until you read and approve again. A collector's pin covers only its program file, so its manifest fields (the poll interval, the label, the description) stay editable in the dialog with the approval kept.

![The update proposal of an installed collector: its row under the installed one, the review pane with the opened-file count, the dependents chip](screenshots/collectors-proposal.png)

### Controls

- Drag a tab left or right to reorder workspaces; the order is kept across restarts.
- Right-click an agent, Jarvis or a tab: model, effort, stop, delete, hide, rename, archive.

![Right-click menu on the auth agent: Open log, Copy hash id, Model, Effort, Hide, Delete agent](screenshots/agent-menu.png)

**Messages between workspaces.**

- Jarvis in one workspace can message Jarvis in another (`tell_workspace`), for example a heads-up about a shared branch.
- Every message wakes an idle target. One that is working reads the message at the end of its current turn; a stopped one stays stopped, and the reply says which targets were not woken.
- While a message waits (a working target), the target's tab shows a count of unread messages, and it clears when the message is delivered.
- To stop endless ping-pong: one Jarvis wakes the same one at most 4 times in 5 minutes, and two Jarvises wake each other at most 6 times in total until you write to one of them. Further messages are only queued and read at the recipient's next turn.

**New workspaces from chat.**

- A workspace's Jarvis can start another workspace with a task (`create_workspace`); use it to hand a separate task to a new one.
- The new workspace gets the same project (unless another is given) and the same Jarvis setup. For the notes folder: another project gets the one last used with it, else the creator's, with its own subfolder `workspaces/<id>/` in it.
- The new workspace sees only the task text, so the task must be self-contained. The creating workspace keeps running.
- The request is refused while the creator works on a message from another workspace, and after 3 creations until you write to it again.

### Pins

![Three pins on the orbit around Jarvis; the Status pin's prompt and its answer in the chat](screenshots/watch-desk.png)

Pins are messages you send to Jarvis often. A dotted orbit around the Jarvis circle carries one small tag per pin.

- Tags are dimmed until you point at them. The pointer in the area of one side lights up that side, and the tag under it a bit more.
- The orbit stays on Jarvis whichever agent you select, and whether the chat is open or not.
- The orbit moves and zooms with the map. Zoomed far out, the tags stop shrinking at a readable size.
- Click a tag to send its text to Jarvis at once: the tag flashes and a beam runs to the circle. Your draft in the chat input and the selected agent stay as they are; a busy Jarvis queues the message like any other.
- Hover the tags of a side (or tab into them) to light them up. The **+ PIN** tag shows only then, below the last tag, and not at all once the list holds 12 pins; a new pin joins the side the tag was on.
- The pin dialog takes the text, sent as written, line breaks included, up to 4000 characters. An optional label, up to 40 characters, is shown on the tag instead of the first line of the text. Hover a tag for the full text.
- Drag a tag to move it: up or down within its side, or across to the other side. The place is saved with the pin. Agents, the chat panel and the window do not shift them.
- The rows of a side re-centre on the circle when you add or delete a pin there. The tags grow with the zoom only when the map is zoomed far out; they keep a readable size.
- Right-click a tag for **Edit…**, **Move up**, **Move down**, **Move to the other side** and **Delete**.
- Pins are per project: every workspace on the same project folder shows the same list, up to 12 pins; at the limit the **+ PIN** tag is gone. Another project has its own list, and a new project starts empty. A workspace without a project uses one global list. Switching workspace swaps the tags.
- The lists live in `$XDG_CONFIG_HOME/jarvis/pins.json`.

### Big teams

- Every agent ends its report with a `VERDICT: verified`, `partial` or `failed` line; Jarvis routes on it.
- A small task goes straight to one agent. A large or unclear goal gets a planner agent first.
- A lead folds its helpers into a `+N` badge while none of them works.
- An agent idle or stopped for over 10 minutes, with nothing fresh under it, sits in the gray pool: on a folded node you cannot tell, an unfolded fan shows the newest three of them dimmed on a gray outer arc, a faint dotted trail threading them. Two gray controls per pool: a `+N` badge next to the fan while the pool is closed, one click reveals the newest three, and a `+N` remainder at the arc's end while the pool still hides someone, one click three more out; while the pool is open a gray `−` sits on the parent's own rim, one click closes the pool fully, nothing gray left on the map. The label of a gray agent shows its status and age instead of the model.
- Only agents Jarvis starts as leads (for a large multi-part area) can hire helpers; other agents work alone.
- A lead shows as running until its helpers are done, then reports to Jarvis once. A restart in between loses that report.
- Jarvis hides agents that were idle over 10 minutes once it has more than 8. Long-stopped top agents sit behind the gray `+N` handle parked at Jarvis's rim: one click opens their gray arc around the ring with the three newest, a `+N` remainder at the arc's end brings the next three, and the gray `−` that stays at Jarvis's rim while the arc is open closes it fully, nothing gray left on the map. The cyan badge's `−` hides like **Hide idle agents**: the fresh idle ones and the whole stopped generation behind the gray handle at once; its `+N` brings back exactly the fresh agents hidden by hand and never opens or closes the gray pool, and the gray handle never touches the cyan side. Right-click Jarvis for **Hide idle agents** (idle groups, the idle and stopped helpers of busy leads, idle and stopped singles, and the whole stopped generation behind the gray handle) or **Show all agents**, which clears every hide, gray hand-hides included: every pool counts its gray agents again and nothing stays hidden for good. A hidden agent is back the moment it works again.

![A big team with both leads open: six redesign helpers and five review passes as moons on the ring, the ten idle keepers still behind the gray handle](screenshots/fold.png)

![The gray second orbit: the gray handle opened to its last page, the ten long-idle keepers sit one ring further out with their status and age, the dotted trail threading them; the leads folded into +6 and +5 inside](screenshots/fold-gray.png)

### Voice input (optional)

Off by default. A mic button next to SEND turns speech into text with a local Whisper model; hold it (or `Ctrl+Space` in the input box, or `Alt+V`), speak and release to send. Setup, controls, the vocabulary and every setting are in [VOICE.md](VOICE.md).

### Connections and squads

- **Connections…** (the Settings menu at the top right) lists how agents reach an LLM: the built-in **Anthropic login** and the gateways you add, for example a company LiteLLM.
- Every workspace runs on a **squad**: the role pool its Jarvis spawns from, the long-lived support agents (logists, which may run their own MCP servers from the squad's catalog), the skills its sessions may use, the built-in tools allow-list every role and logist runs on, the cost ceiling and the session limits. **Squads…** (Settings menu) lists the squads, marks the default and edits them through their General, Roles, Logists, Skills and Tools tabs; the New workspace form picks the squad with the default preselected.
- The label `via <squad name>` at the bottom left shows the squad of the open workspace and the connection its arbiter uses; clicking it opens the squad picker (the rows in name order, the current squad marked CURRENT).
- Changing the squad stops all agents of the workspace and starts new sessions without their earlier conversation (the files stay): Jarvis never continues a conversation under another provider.
- Everything about the two dialogs, their files, their fields and their guards: [CONNECTIONS.md](CONNECTIONS.md).

![The Connections dialog: the login row, a gateway, its model table and the Settings block](screenshots/connections-dialog.png)

![The squad edit dialog: the General tab with the arbiter, the ceiling and the limit chips](screenshots/squad-edit.png)

### Health dot

![The status strip: the via line with the squad and connection, and the health dot](screenshots/status-bar.png)

- The dot at the bottom left shows whether the connection of the open workspace works, from the outcome of real runs. It follows the open workspace, not a global state.
- Green: the last run through it succeeded. Amber: slow or rate limited. Red: auth, network or server error. Grey: nothing has run through it yet.
- Bad prompts, tool errors and aborted runs do not change it.
- Click to test now: one tiny request through the connection of the open workspace's squad. While it runs the dot is a spinner, and the outcome lands like a real run.

### Notes folder

A workspace can point at a persistent markdown folder, shareable between workspaces. Set it in the **+** dialog when creating the workspace, or change it later on the **Settings** tab of **Workspace setup** (the **CHANGE** box: leave the path empty to clear it). Jarvis keeps it up to date and commits it to git after each turn. Layout, open items, commits, archiving and everything else: [NOTES.md](NOTES.md).

### Workspace setup

- Right-click a workspace tab for its menu: **Copy hash id** (the workspace id grey on the right), **Rename**, **Workspace setup**, and below the lines the red pair **Stop all agents** (it asks twice) and **Archive workspace**. The menu opens below the tab, never over it.
- The Settings menu at the top right holds the global dialogs: **Archived workspaces…**, **Runners…**, **Metric collectors…**, **Connections…** and **Squads…**.
- **Workspace setup** opens one dialog with a tab per concern of that workspace: **Squad** (the **Cost ceiling** head with the squad's own number, the **Override, USD** row that sets this workspace's own ceiling until removed, and a Follow / On / Off choice per role and logist of the squad: the workspace's own word over the squad's Enabled switch, see [CONNECTIONS.md](CONNECTIONS.md#squad)), **Runners** and **Metric collectors** (which ones this workspace may use, and their settings; the same views as the Settings-menu dialogs, and a tab shows only while the server has at least one of its kind), **Panel metrics** (which metrics show, the order of the cards and their tiles, graphs by default), **Crons** (the workspace's own scheduled prompts: **New cron** starts one, each row edits the schedule, the prompt, the description, the target agent and the once flag, and **Delete** asks once before it drops the prompt text; the same store the chat tools write, at most 12) and **Settings** (the workspace's own facts; today the **Notes folder** row with the full path and a **CHANGE** button that opens an input box).
- Each tab saves alone: **Cancel** reverts only the active tab, **Save** saves only it and the dialog stays open. A tab with unsaved changes carries a warn dot on its label.
- Closing the dialog with unsaved changes in any tab asks once and lists the tabs.
- The dialog always follows the workspace it was opened from, also when you open it from a background tab. When that workspace goes away (archived), it closes by itself.

![The Settings gear menu with its entries](screenshots/gear-menu.png)

![The Panel metrics tab of Workspace setup: two curated collectors, the search, the shown counts](screenshots/workspace-setup.png)

### Panels and jobs

Panels are pinned blocks above Jarvis's chat. They show only while Jarvis (the center circle) is selected and at least one panel has something to show.

![The Metrics tiles with their sparklines and one pipeline above Jarvis's chat, its running rows ticking their live times, on a wide screen](screenshots/metrics-tiles.png)

**The Jobs panel.**

- **Jobs** lists long jobs: CI runs, training, deploys. A job is a row with a state edge (failed red, waiting amber, running cyan, done dim), its id (a link when the runner source gives one), label, step, progress, time running and, when the runner source has it, the cost as `$12.40` (hover shows `Cost as of 14:05`).
- A field the runner source does not return is not shown at all, never as a placeholder.
- A runner source can also print free `fields` cells (key and value). Every key that any row carries becomes its own extra column, named by the key (at most eight); hide, move or resize them like every column from the **#** button. A row without a value shows a dash in that column, and when no row carries fields the columns are gone.
- Rows sort: failed first, then running, waiting and queued, the ended ones last; the most recent change first inside each group. Drag a row to put it where you want; the order is kept per workspace, and **Reset order** (the jobs list) brings the sort back. A failed row stays highlighted even under your own order.
- A finished row stays until you press **×** on it or **Clear done**. **↻** checks now; while the check runs the button is a spinning glyph and ignores clicks, then restores. The button shows only while the section is open. Rows that Jarvis cannot refresh (runner source failed, disabled or changed) are dimmed; the runner filter names the reason.
- Each panel has a header with its summary as count chips (`1 failed`, `2 running`, `1 done`; hover lists every count) and a fold arrow. A Jobs panel with nothing running or failed starts folded.
- Folding and hiding are kept per workspace in your browser, except the Metrics switch, which Jarvis keeps per workspace on the server (a new workspace of a project starts with the layout you last used there). Hide or show a panel in **VIEW**, group **Panels**.
- The tab shows a badge for Jobs: `✕2` failed, `⚠` stale, `◐1` waiting, `▶3` running. With nothing failed, stale, waiting or running there is no badge.

![The Jobs panel of the harness board: five live runs with their pods and running times, the cluster-reload failure with its cause inline, three graded rows dim, the header chips counting 1 failed, 5 running and 3 done; the run id first, the job's title second](screenshots/jobs-panel.png)

**Panel zones and heights.**

- An open panel is a zone: it scrolls its own rows with the mouse wheel behind its opaque header, and a fade at the bottom marks that more rows are below.
- Drag a zone's header to reorder the panels: the pressed zone dims, a lit rule marks the edge the drop lands on, and Escape cancels. A plain click on the header still folds the zone. The order is kept per workspace on the server, like the Metrics layout, and a new workspace of a project starts with the order you last used there.
- A divider under the zone sets its height. Drag it: the height snaps to whole rows and a tooltip near the pointer counts them. Double-click the divider to go back to the automatic height: all rows, capped per panel (Jobs 8 rows, a pipeline 6, Crons 6, Metrics two tile rows or ten list rows).
- The height is kept per panel and workspace in your browser.
- If the panels together are taller than the window, the stack never scrolls: the bottom-most zone shrinks first, never below two rows, and the chat always keeps room (about 160 px).

**Columns (wide layout).**

- In a wide panel, rows form one table: each column starts at the same x in every row. The Jobs zone scrolls sideways when the columns need more room; nothing stays pinned.
- Drag the right edge of any column to set its width for all rows. There is no floor: 0 is the only bound, and the header label truncates like any cell. Double-click the edge to reset the width.
- The widths are kept the same way, per panel in the browser, also when you switch to another workspace and back.
- A header row names the columns. Drag a name to another place (a line shows where it lands) to move the whole column, or press Alt+Left or Alt+Right on a focused name. Escape cancels a drag; a double-click on a name restores the default order. The order is kept per panel in the browser.
- A column no row fills is hidden by default until a row fills it.
- The **#** button at the right end of the header lists the columns with a checkbox each. Untick one to hide it; the title column (Job or Ticket) is always shown. The button badge counts the hidden columns that some row fills, so an empty hidden column gives no badge.
- Until you tick or untick a column, the Jobs and pipeline panels show a column only while some row has a value in it: an empty column is unticked, is shown when data arrives and hidden again when it empties. After your first toggle, your list stays as you left it.
- **Reset columns** restores order, widths and hidden columns of that panel. Hidden columns are kept per panel in the browser and apply to the wide layout only.

**The runner filter.**

- All jobs of the workspace sit in one flat list with a Runner column. The `Runner: All runners, 11 jobs` button in the section header opens a list with `All runners` and one entry per runner: name, mode, job count, and `stale` or `N failed` chips when they apply.
- Picking one shows only its rows; the choice is kept per workspace in your browser.
- Runners are added to a workspace in the **Runners** tab of **Workspace setup**, not in the panel.
- With one runner selected, a thin banner above the list names why it is stale or failed. With `All runners` there is no banner; the chips carry the state.

**Runner sources.**

- Runner sources are small scripts that you approve once. A runner source runs on your machine with your rights, outside the agent permission checks: approve only what you read.
- When a job has no runner source and someone keeps checking it by hand, and the workspace has a notes folder, Jarvis offers to build one. It asks once per kind of job and records your answer in `runners.md` in the notes folder. Without a notes folder Jarvis cannot build runner sources and tells you to set one.
- Jarvis puts a job on the panel with `watch_runners` right after it starts the job, then starts one runner of that runner source for the job and checks it every minute or so. Nothing asks a model: a check costs no tokens.
- Jarvis gets one batched message per check round that lists every job that changed state; a stopped Jarvis gets it with your next message.
- A runner source whose manifest has a `cancel` member can also cancel a job. Jarvis does it only when you ask (or a pipeline rule you wrote asks), never on its own and never in a poll. Its approval card says "Can cancel jobs" with the command.
- While proposals wait, the SETTINGS button shows an amber dot and the waiting count in its tooltip.
- The **Runners** tab of **Workspace setup** picks which runner sources one workspace may use; no choice means all approved ones. The contract, the dialogs, the approval flow and how to write one: [RUNNERS.md](RUNNERS.md).

![The Settings gear with its amber dot while two proposals wait; the menu open under it and the two approval cards above the chat](screenshots/gear-menu-pending.png)

**The Metrics panel.**

- **Metrics** shows the numbers and verdicts of systems you want to keep an eye on (a cluster, a web service) as one card per metric collector: values with a graph of the last 24 hours, text values as colored chips. **Graphs** hides the graphs.
- A card that is fresh shows the time of the last good poll in the normal text color.
- A stale one (no good poll for 3 intervals, or the files changed since you approved) shows it in amber. A failed one (the last poll failed) shows it in red, with `just now` or the age and the reason or error under the name, and the last values stay, dimmed.
- The panel is on by default; tick or untick Metrics under Panels in **VIEW**. The gear button on the panel head opens its settings popover: **Group headers** shows the group titles in the cards (off by default; while it is on, a dragged tile stays inside its group), **Show graphs** writes the same setting as the **Graphs** head button, and one box per collector hides or shows that collector in this workspace only.
- The **Panel metrics** tab of **Workspace setup** chooses which metrics show: one checkbox per metric, a search across every collector, **Show all**, **Reset defaults** and **Reset order** (cards back to the order of the scripts).
- A metric a script marks `always` has no checkbox and cannot be hidden; an off-by-default one says `the collector says off`. The **Metric collectors** tab of **Workspace setup** picks which collectors a workspace may use.
- Drag a card by the dotted grip in its header, or a tile or row by its body, to put it where you want; a drop mark shows where it lands, and on a focused grip Alt+arrow keys move it one place.
- New metrics and collectors go after the ones you ordered. With group headers on, a metric stays under its own header and moves only within it.
- The whole layout (panel switch, hidden collectors, shown metrics, order, group headers, graphs) is kept per workspace by Jarvis, not in your browser: it survives a restart and a fresh browser profile, and a new workspace of a project starts with the layout you last used there.
- The tab badge shows `✕N` for failed collectors, else `⚠` for stale ones; it counts all collectors the workspace allows, also those you hid in the panel.
- Turn the whole feature off with `enabled: false` in `metric-collectors.json` (see Settings); there is no env flag for the Metrics panel. Cards, staleness, the dialog and the contract: [METRIC-COLLECTORS.md](METRIC-COLLECTORS.md).

![The Metric collectors dialog: the cluster-health collector with its healthy verdict strip, headline value and sparkline](screenshots/collectors-dialog.png)

**The Pipeline panel.**

- Each running pipeline gets its own panel section: its items, a Pause/Resume button and a pool stepper.
- The Pipelines button of the header opens the Pipelines dialog: one overlay with the whole pipeline (the RUNS tab: steps, items, queue, escalations; the MANAGE tab: pool, autoscale overrides and metric targets; the read-only SPEC tab) and the spec catalog with a Start button. An escalation routed to you shows answer buttons there.
- Turn pipelines off with `enabled: false` in `pipelines.json` (see Settings); there is no env flag. Everything about pipelines: [PIPELINES.md](PIPELINES.md).

**The Crons panel.**

- A cron is a scheduled prompt: at each fire, Jarvis sends the prompt to the target agent as a message. A cron may also carry a description, an optional user-facing note of at most 200 characters (`cron_create` sets it, `cron_update` changes or clears it, an empty value clears). The read-only **Crons** panel lists them: the schedule in mono, the description in its own cell beside the prompt (clipped by the cell, the full text in a tooltip) and the next fire. The tooltip also holds the target agent, the last fire and the `once` mark of a one-shot.
- Two ways to make and change them: tell Jarvis in chat what to schedule, change or delete, and it uses its own `cron_create`, `cron_update` and `cron_delete` tools for the workspace; or edit them by hand in the **Crons** tab of **Workspace setup**, which writes the same store through the same rules. Turning a saved recurring cron into a one-shot there asks through an amber confirm bar first: it is the same act as Delete, only delayed to the next fire. At most 12 crons in one workspace.
- The timers live in the server, so they survive agent stops, arbiter resets and a Jarvis restart. A fire missed while the server was down (or the workspace archived) happens once at the next start and the schedule resumes from there; a one-shot that missed fires once and deletes.
- A fire whose target cannot take it (stopped, in error or gone) is held and handed over in front of that agent's next message, so nothing is lost.
- The panel shows only while the workspace holds a cron; hide it like any other panel in **VIEW**, group **Panels**. The SDK's own session-only cron of the agents is switched off: this is the one cron system.

![The Runners dialog: three sources, GitHub PRs selected with its running count, the Jobs tab with the inline Cancel confirm](screenshots/runners-dialog.png)

### Open items

![The Open items panel: five items, the you badge first, the parked reason, the header counts](screenshots/open-items.png)

With a notes folder, the read-only **Open items** panel shows the workspace's `open-items.md` above the chat. Tell Jarvis in chat that an item is done and it edits the file. Details: [NOTES.md](NOTES.md#open-items). Turn it off with `JARVIS_OPEN_ITEMS=0` (see Settings).

### Code blocks

- Every fenced code block in the chat has a **Copy** button at its top right (shown on hover or keyboard focus, always on touch screens). One click copies the whole block.

### Clickable files

- An absolute path in a chat message (also inside `` `code` ``, not in fenced blocks or URLs) that ends in `png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`, `pdf`, `txt`, `md`, `log`, `json`, `ts`, `tsx`, `js`, `mjs`, `css`, `html`, `yml`, `yaml`, `toml` or `py` is a link.
- A relative path (`src/server.ts`, `README.md`, with an optional `:123` or `:123:4` that is ignored) is a link only when it resolves to an existing file. The lookup order: the workspace's project folder, its notes folder, the notes root, the agents' worktrees. The first match wins; no match stays plain text.
- A bare name such as `foo.ts` matches only at the top of one of those folders.
- A plain click opens the file in the system default program (`xdg-open`; `open` on macOS): image viewer, text editor, PDF reader. An `md` file opens in Jarvis's own Docs dialog over the chat instead: every file you open gets its own tab in one strip under the title, drawn like the workspace tabs, one document shows at a time and each one remembers how far you read. Drag the head to move the dialog, drag its corner to resize it; the size and the place are remembered for every workspace and survive a reload. The chevron, the cross, the footer Close button and Escape dock it to the Docs pill at the bottom-left corner (right of the Questions pill) with the open count, and a click on the pill brings everything back. With the docs docked and no other dialog open, Escape brings them back too. The small cross a tab shows on hover closes that one file. Unread reports arrive as tabs with an amber dot: a click opens the file and clears the dot, and a report sent again while you have it open updates the open page by itself, keeping your reading position. What is open belongs to the workspace you opened it in, and the server keeps it: a reload (or another browser) brings the same tabs, the active one and your reading positions back, and switching workspaces shows that workspace's own docs the same way. A brief note says "opened in system viewer" only for the system program; an error shows as a message. Jarvis runs on your machine, so the program opens there.
- The link keeps its address, so middle-click or ctrl-click still opens the file in a browser tab, served read-only by Jarvis (`GET /local-file?path=`).
- Only files below these folders open: `/tmp`, `~/Pictures`, `~/Downloads`, `~/Documents`, `~/.local/share/jarvis` (or `$XDG_DATA_HOME/jarvis`) and `~/IdeaProjects`. `JARVIS_FILE_ROOTS` (colon-separated) replaces the list. Opening in a browser tab uses the same rules and these file types: images, `pdf`, `txt`, `md`, `log`, `json`. Scripts, executables, `.desktop`, `.AppImage` and unknown types never open. At most 10 opens per 10 seconds.
- Screenshots and mockups that Jarvis makes for you go into a `shared/` folder of the workspace: `<notes folder>/workspaces/<workspace id>/shared/` when the workspace has a notes folder (notes are committed to git, so large images add to that repo), else in the workspace's data folder. Jarvis names them in chat as links.
- Never served, whatever the folder: anything below a dot folder (`.ssh`, `.git`, `.config`, ...), names that look secret (`secret`, `password`, `token`, `credential`, `.env`, `.pem`, `.key`, ...), symlinks that leave the folders, directories and files over 20 MB. Jarvis answers 404 for all of these, so a denied file looks like a missing one.
- `html` and `svg` files open in a browser tab (html as plain text, svg sandboxed), never in the system viewer. SVG opens in a sandbox: its scripts do not run.

## Safety

- **Your project folder is never edited directly** when it is a git repo. Each agent works in its own git worktree on branch `jarvis/<agent-id>`. You review and merge.
- When an agent is stopped or its workspace is archived, its worktree and branch are removed if the branch is merged into `main` (or has no commits) and the worktree has no uncommitted changes. Anything else is kept and listed.
- **Nothing is lost silently.** Deleting an agent with unsaved changes asks you to commit or discard them. It also names the files no commit keeps, which can only be discarded: files your `.gitignore` ignores (`.env`, `node_modules`), and all files of an agent that works outside git.
- Archiving refuses while agents work, and commits unsaved work first. Ignored files move into the archive with the workspace and come back on restore; one the restored branch now has a file for stays parked, and deleting the agent names it. Jarvis never deletes agent branches.
- **Conflicts are flagged early.** When an agent's turn ends with a new commit, Jarvis trial-merges its branch with `main` and with the branches of the other live agents of the same repo.
- On a conflict, Jarvis gets a message naming both agents or branches and the conflicting files, and decides: let one agent rebase, split the files, or ignore it.
- The check changes no branch, worktree or file, resolves nothing and stops nobody. It sees a conflict only once the work is committed, and does not see semantic conflicts that merge cleanly (a renamed function and a new caller of the old name).
- **Agents cannot run code through Jarvis's own git.** Jarvis takes the git dir from your repo, not from the worktree's `.git` file, which an agent could replace. Repos nested in a worktree are not looked into.
- **Archive, not delete.** Closing a workspace archives it (also the last one: zero workspaces is fine and shows the empty screen), and you can restore it with all conversations. Agents whose branch you have since merged and deleted come back without a workdir; delete them.
- If a branch is checked out somewhere else, the restore fails with that error and the workspace stays in the archive. Permanent delete works only in the archive and asks you to type the workspace name.
- **Local only.** The web UI listens on `127.0.0.1` and rejects requests from other websites.
- **Restarts are safe.** Every event is written to disk. After a restart the map, logs and costs return, and agents continue on the next message.

## Costs

- Every agent is a separate LLM session. Each panel shows its cost and the sum with its helpers; the workspace tab shows the full spend of the workspace, including stopped and deleted agents.
- What a turn costs depends on the model entry of the connection. With prices in the model entry, Jarvis computes the cost from the token counts; without prices the turn costs $0, except the built-in Anthropic login, which counts the provider's own total. Pricing rules and cache costs: [CONNECTIONS.md](CONNECTIONS.md#cost).
- **Session budget** (the squad's `limits.maxBudgetUsd`, default $50 per session): at 80% the agent gets one wrap-up notice (commit, report, stop itself); at 100% the session stops at a turn boundary with one wrap-up turn for commit and report. Restarting the agent resets the counter. The turn limit (default 1000), the backstop rules and everything else about session limits: [HARNESS.md](HARNESS.md#session-limits).
- **Squad ceiling** (`costCeilingUsd` of the squad, default $50, `0` = off): each workspace warns once at 80% and refuses new agents at 100%, with an error that names the squad. It never stops running agents. The ceiling belongs to the squad; a workspace may carry its own number instead, set in the **Override, USD** row of the Squad tab (the `via` line shows it in amber while it is set), and it applies until the row is emptied.
- **Long context costs more.** Press **COMPACT** to summarize. When a helper's context passes its soft alert bound (half of its context window: the window of its connection's model entry, else the one its session reported, else the fixed 150k; without any model entry the fixed 200k) or its cost passes $10, its lead (or Jarvis) is told, and can restart it with a summary.
- Nothing is stopped automatically.

**Jarvis's own context resets automatically.**

- The bounds are percents of the model's context window (50 and 75 by default, set on the model entry of the connection). Past the soft bound the reset happens at a calm moment (no agent of the workspace runs or waits); past the hard bound it happens regardless. Either way it waits a quiet second following one of Jarvis's results.
- With a notes folder, the server first asks Jarvis to update its `status.md`, `open-items.md` and journal in its workspace folder of the notes folder (one save-notes turn; skipped without a notes folder), then ends the session and starts a fresh one in the same workspace.
- The fresh session gets a seed: the agent list, its last message and the messages it may not have handled. A fresh session that starts large cannot reset again until it has grown 50k beyond its first turn.
- Workspace, agents, board and log are untouched; the log shows a compaction marked `reset`.
- The save-turn wait and the per-squad override of it: [NOTES.md](NOTES.md#context-reset).
- The **RESET** button next to COMPACT in Jarvis's panel is a direct order: it resets whatever the size, and the save turn cannot stop it. Jarvis is told you ordered the reset and must not argue; if that turn fails or runs past the save wait, the session is replaced anyway.
- The confirmation depends on the notes folder: with one, Jarvis saves its state there first; without one nothing is saved, only a short summary survives, so use COMPACT instead.
- The button is hidden while Jarvis works; a running turn is never interrupted. COMPACT is unchanged.

## Agent memory

Every agent keeps a memory folder of durable facts, so what was learned in one session is not lost in the next:

- **Task memory**: when Jarvis starts a task with a memory name, every agent of that task shares one folder, helpers included. The same name reuses the same folder.
- **Project memory**: agents working in the same git repository share one project folder, across workspaces.
- **Workspace memory**: everything else remembers in its own workspace folder.

Jarvis, the coordinator of a workspace, is the only one that reads the global rule book (`~/.claude/jarvis-memory/global/`, rules that outlive projects).

- Agents get nothing global: Jarvis puts the rules a task needs into its brief.
- Memory folders are read-only for every agent except its own resolved one: folders of other workspaces, projects and tasks, and an agent's own workspace folder when it works in a task or project folder.
- The only way in is Jarvis's `memory_promote`, which copies a file up after checking it holds no secrets. A promote into the global rule book never lands on its own: it waits for your approval in the Questions dialog, and Jarvis is told when you decide. A rejection drops the waiting copy; the file stays in the workspace.
- Archiving a workspace moves its memory folders with it; the project and global folders stay.

`JARVIS_MEMORY=0` turns the whole feature off: no memory folders, no memory tools, no prompt text.

![The chat pane of a context past its soft bound: the amber ctx figure in the header with the COMPACT and RESET slots](screenshots/context-compact.png)

## Settings

`jarvis start` and `jarvis restart` print whether voice input and the Telegram bridge are on and where each setting came from. Details: [VOICE.md](VOICE.md#configuration), [TELEGRAM.md](TELEGRAM.md#start-with-jarvis). `jarvis restart` also waits for the restart to finish and prints the outcome: the new pid, or that the restart was aborted (the new server did not come up; the reason is in `server.log` in the data folder). A Ctrl-C during the wait leaves the outcome unknown.

All optional. Set as environment variables before `jarvis` or `npm start`:

| Variable | Default | What it does |
|----------|---------|--------------|
| `PORT` | `7777` | Web UI port |
| `JARVIS_PERMISSION_MODE` | `auto` | `auto`, `acceptEdits`, `default`, ... |
| `XDG_DATA_HOME` | `~/.local/share` | Data folder. `jarvis/squads.json` in it is the squads store (roles, logists, ceilings, plugins, the MCP catalog), created from the example on first start; `jarvis/runners.json`, `jarvis/metric-collectors.json` and `jarvis/pipelines.json` are the feature configs, created with defaults on first start ([CONNECTIONS.md](CONNECTIONS.md), [PIPELINES.md](PIPELINES.md#settings)). Restart Jarvis after editing any of these files; a must-have setting that is missing or invalid stops the server with a message |
| `XDG_CONFIG_HOME` | `~/.config` | Config folder: `jarvis/connections.json` (the gateways and their keys, readable only by you), `jarvis/telegram.json` (the Telegram bridge settings, created with defaults on first start, [TELEGRAM.md](TELEGRAM.md#configuration)), `jarvis/pins.json` and the env file below |
| `JARVIS_OPEN_CMD` | `xdg-open` (`open` on macOS) | Program that opens a clicked file; it gets the real path as its only argument (tests use a stub) |
| `JARVIS_FILE_ROOTS` | `/tmp`, `~/Pictures`, `~/Downloads`, `~/Documents`, `~/.local/share/jarvis` (or `$XDG_DATA_HOME/jarvis`), `~/IdeaProjects` | Colon-separated folders whose files chat links may open (see Clickable files) |
| `JARVIS_OPEN_ITEMS` | `1` | `0` turns off the Open items panel and its prompt text |
| `JARVIS_MEMORY` | `1` (on) | Agent memory: per task, project and workspace memory folders plus the global rule book only Jarvis reads ([Agent memory](#agent-memory)). `0` turns it off |
| `JARVIS_VERIFY_GATE` | unset | JSON object from repo path to a shell command that runs when an agent reports `VERDICT: verified` ([HARNESS.md](HARNESS.md#gate)); overrides `<notes>/gate` |
| `JARVIS_VERIFY_GATE_TIMEOUT_S` | `600` | Time limit of a gate command |
| `JARVIS_SLOW_EXEC_MS` | `500` | A git call or turn-end step slower than this many ms is logged to `server.log` as `slow ...` |
| `JARVIS_SLOW_REQUEST_MS` | `500` | An HTTP request slower than this many ms is logged as `slow request ...` |
| `JARVIS_LAG_MS` | `250` | An event-loop stall longer than this many ms is logged as `event loop lag ...` |
| `JARVIS_DEBUG_LOGS` | unset (off) | `1` logs the HTTP requests Jarvis itself sends (method, URL, status, bodies) to `server.log`; off by default, no line and no other change. API keys never appear in it |
| `JARVIS_LIMIT_CPU`, `JARVIS_LIMIT_MEMORY`, `JARVIS_LIMIT_MEMORY_MAX`, `JARVIS_LIMIT_SWAP_MAX`, `JARVIS_LIMIT_TASKS` | unset (off) | Resource limits for the whole daemon and its agents, see [Resource limits](#resource-limits) |
| `JARVIS_TELEGRAM` | unset (off) | `1` starts the Telegram bridge with Jarvis; off by default. Other values and the env file: [TELEGRAM.md](TELEGRAM.md#start-with-jarvis) |
| `JARVIS_VOICE`, `JARVIS_VOICE_*` | unset (off) | Voice input (`1`, or `cpu` for CPU mode; off by default) and its tuning. All variables are in [VOICE.md](VOICE.md#configuration) |

Models, efforts, squads, session limits, the cost ceiling, agent plugins, the browser tool and the Claude binary live in the two config files, not in env flags. The full developer table of every setting: [ARCHITECTURE.md](ARCHITECTURE.md#configuration).

**Width of the chat panel.**

- The chat panel is 440 px wide by default. You can drag its edge wider but not narrower.
- In a window narrower than about 472 px the panel overlays the window at the window width instead of shrinking further.
- Its header keeps the name and the buttons on one row and the info items (model, effort, cost, context) below. A long line wraps between items, never inside one.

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

- Before the start Jarvis tries the same `systemd-run --user` call with `true`.
- When that fails (no Linux, no systemd user session, or systemd rejects a value) or a value is invalid, Jarvis starts without limits and `jarvis start` prints one `limits skipped: ...` line with the reason.
- Limits are fixed when the daemon starts: change them, then run `jarvis restart` (which keeps them). Restarting the daemon any other way starts it without limits.
