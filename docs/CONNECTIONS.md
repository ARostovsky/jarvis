# Connections and squads

How Jarvis and its agents reach an LLM, and how the arbiter's team is put together. Two files drive it:

- `connections.json` at `$XDG_CONFIG_HOME/jarvis/connections.json` (default `~/.config/jarvis`), mode 0600: the gateways and their API keys. The schema is `src/agents/connections.schema.json`. A missing file means only the built-in **Anthropic login** of this computer is used. The file may also exist holding just the login record, no gateways.
- `squads.json` at `$XDG_DATA_HOME/jarvis/squads.json` (default `~/.local/share/jarvis`): the squads (role pool, logists, cost ceiling). The schema is `src/agents/squads.schema.json`. A missing file is auto-created from `templates/squads/squads.example.json` with one log line.

Every property of both schemas has a `title`, a `description` and an `x-allowed` line: the file says what it accepts. Rules of both files:

- The dialogs write both files. Both are re-read at every use, never cached, so a hand edit applies to the next session start.
- A must-have fault stops the server before it listens, with a plain message. Anything else wrong prints one warning, and its default is used.
- Every API write validates first: a bad edit is refused to the caller, never written.

The code: `src/agents/connections.ts` (the connection store), `src/agents/squads.ts` (the squad store), `src/agents/logists.ts` (the logist lifecycle), `src/agents/agents-roles.ts` (role resolution and clamping). Internals: [ARCHITECTURE.md](ARCHITECTURE.md).

Contents:

- [Connections](#connections)
- [The Anthropic login and its settings record](#the-anthropic-login-and-its-settings-record)
- [Models](#models)
- [effortMap](#effortmap)
- [Harness](#harness)
- [Squads](#squads)
- [Roles](#roles)
- [Logists](#logists)
- [Skills](#skills)
- [Squad](#squad)
- [Cost](#cost)
- [Status and health](#status-and-health)
- [The cache-stable seed invariant](#the-cache-stable-seed-invariant)
- [The LiteLLM cache_control transparency note](#the-litellm-cache_control-transparency-note)
- [Example](#example)

## Connections

![The Connections dialog: the login row, a gateway, its model table and the Settings block](screenshots/connections-dialog.png)

A **connection** is one gateway that speaks the Anthropic protocol through a proxy (LiteLLM and similar), or the built-in Anthropic login (no connection at all). Fields per connection:

- `id`: what squads name.
- `name`: shown in the UI.
- `baseUrl`: the proxy root. A trailing `/` or `/v1` is stripped; Claude Code adds `/v1/messages` itself.
- `apiKey`: the bearer token. Required: a gateway needs a key.
- `harness` and `models`: see below.

The file keeps mode 0600 in a 0700 directory, written through a temp file and rename. Secrets belong to config, not to the data dir that travels with archives and test runs.

Key handling:

- The API and UI never return the key: `hasKey` and the last 4 characters only.
- An update with an empty `apiKey` keeps the stored one (an API-level rule, not a schema rule).
- The key appears only in the env of a session and in the `Authorization` header of a test request. Test results and error texts have it replaced by `***`.

Env injection. A session started under a connection gets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ENABLE_TOOL_SEARCH=true`, in the process env and in `settings.env` merged over the user settings (the CLI lets `~/.claude/settings.json` env win over the process env):

- Every `ANTHROPIC_*` variable, `CLAUDE_CODE_OAUTH_TOKEN` and every `CLAUDE_CODE_USE_*` flag is removed from both copies first.
- The user `apiKeyHelper` is dropped, so no leftover login, token or backend beats or mixes with the gateway.
- With no connection (the Anthropic login) the env and settings stay unchanged.
- Each session remembers the connection it started under (`connectionKey()`, `id|baseUrl`): a stored session id is never resumed under another endpoint.

The top-level `claudePath` says where the claude binary of the harness is, instead of the one on PATH. The value `bundled` uses the copy inside the SDK package.

There is no default connection: the squad of a workspace picks the connection of its arbiter, roles and logists. Resolution and refusals:

- An agent spawned without a role runs on the workspace's own connection choice, else the squad arbiter's connection.
- A spawn, a logist spawn and a send that would start a session (the arbiter's own path included) are refused up front when the resolved connection does not serve the model it would run, the login's catalog included.
- The squads file is validated the same way at boot: a squad whose arbiter, role or logist names a model the named connection, or the login catalog, does not serve does not start.

## The Anthropic login and its settings record

![The login pane of the Connections dialog: identity facts, the editable Settings block and the Context prompt section](screenshots/connections-login-pane.png)

The built-in **Anthropic login** is not a stored connection: it is the absence of one (its key is the empty string). It runs under your own Claude CLI login with its own model catalog. `resolveConnection` with no picked id resolves to no connection: the login.

Its row in the Connections dialog opens its own pane:

- read-only identity rows: what it is, auth, harness, health, which squads use it
- a read-only endpoint block
- the same editable models table a stored connection has
- one editable **Settings** block
- the same **Context prompt** section a stored connection has: its text lives in `squads.json` under the reserved `@login` id, not in the login record.

SAVE writes the models table and that block into the top-level `login` record of `connections.json`, through its own route (`/api/connections/login/update`), never through the connection CRUD, and the Context prompt into the `@login` key of `squads.json` in the same save. Fields of the record:

- `effortMap`: like a connection's, applied to every session that runs under no connection (all roles, the arbiter, quick asks and probes).
- `models`: the model catalog, one entry per model with the same fields a connection model entry carries (id, label, capabilities, context window, reset, pricing, thinking). An entry with only an id is stored: the id is the catalog value.

Catalog rules:

- The catalog is what an arbiter, role or logist under no connection may name.
- A model a squad names cannot be removed; the refusal lists the squads. The last id can never be removed either.
- Renaming a model id in place is the swap: the save warns first (the squads, roles and logists naming the old id, and that their running sessions stop cleanly and start fresh ones on the new model), then rewrites every no-connection reference in the squads file to the new id and re-lifts the sessions on the old one. A bare remove of a named model stays refused.
- An absent or empty record enforces nothing.
- While the record is empty, a boot seed adopts haiku, sonnet and opus plus every model string the squads file names under no connection, all capabilities true.
- The arbiter's reset bounds read the entries like a connection's model entry; without a value the session-reported window and the 50 / 75 percent defaults apply.

The record is never a Connection: it gains no id, name, baseUrl, apiKey or harness, and the connections array never holds it. An all-empty save of a record without models removes it.

## Models

Each connection lists the models its gateway serves, one entry per model:

- `id`: the model name exactly as the gateway knows it (for example `claude-sonnet-5-5` or a self-hosted name). Passed to the SDK unchanged. For the Anthropic login the id must be one of its catalog; an id the installed claude CLI does not know fails at the CLI itself, and an alias resolves to the newest release that CLI knows (update the CLI, or write the explicit id).
- `label`: optional short name the UI shows instead of the id (the agent card metadata, the node status lines, the model pickers and the squad role summaries). Without it, or blank, the id is shown. Where a label replaces the id, the id stays reachable in the tooltip of the agent card and the graph node; the Connections dialog always shows both. Edited per model in its models table; what squads and roles store is always the id.
- `capabilities.vision`: true when the model can read screenshots and photos. Boot validation refuses a base-vision role on a model without it, and the role lines carry a `[sees images]` marker that tells the arbiter where image tasks may go; nothing hard-blocks an image Read at runtime.
- `capabilities.websearch`: true when the model may use the WebSearch tool; a session of a model without it runs without web search (withheld at session start; a live `/config` model switch applies at the next session).
- `thinking`: false disables extended thinking for this model: the session options carry `thinking` disabled to the gateway. Meant for non-Anthropic gateways whose models reason by default even when nothing asks for it. Without the field, or true, the SDK default applies. The Connections dialog edits it as the third model chip, "think" (positive capability semantics like vision and web: lit = thinking on, the default; dim = thinking disabled); the chips sit on the model row's capabilities line below the fields, after the line's "Capabilities:" caption. It applies at the next session start, like the websearch withhold.
- `contextWindow`: the model's context window in tokens. The reset percents apply to it. Without it the session-reported window is used.
- `reset`: `{softPercent, hardPercent}`, integer percents of the context window, defaults 50 and 75, soft lower than hard (a cross-field rule checked at boot and at every save). The soft bound waits for a calm moment, the hard bound resets at the next result. When neither a declared window nor a session-reported window is known, the flat internal defaults 150000/200000 remain. Reset bounds live here, on the model entry, never on a squad or role. The Connections dialog shows an unset percent as its inherited default: the empty field ghosts the number and the matching preset chip stays lit, so the row always reads the effective percent.
- `pricing`: what one million tokens cost in US dollars: `inputUsdPerMtok`, `outputUsdPerMtok` and optional `cacheReadUsdPerMtok` (left out: 10 percent of the input price). Without this block the model costs nothing in Jarvis (see [Cost](#cost) below).

## effortMap

`effortMap` translates the Jarvis efforts `low`, `medium`, `high` into the words this provider understands. Without it the words pass through unchanged. Example for GLM: `{low: "low", medium: "high", high: "max"}`.

Where the mapped word goes:

- Into the SDK's `options.effort` at session start.
- Into `applyFlagSettings` at a live `/config` change.

The squad edit dialog shows the effect of the map everywhere:

- Every Effort select (arbiter, role form, logist form) carries the sent word in the option label: the value reads "medium -> 'high'".
- A muted line under the select states the whole sentence ("medium sends 'high' to <connection>").
- A hover or focus popover shows the whole map, with a link that opens the Connections dialog.
- Role summary rows gain a "sends 'X'" suffix only where the map changes the word.
- A read-only "Effective efforts" block at the bottom of the General tab lists every arbiter, role and logist mapping, pass-throughs and no-map connections included, in arbiter, roles and logists sections so the ids never interleave; each role and logist section lists its ids in id order.

The Jarvis vocabulary itself is only low, medium and high everywhere (spawn roles, squad file, pipeline steps, UI pickers); a provider's `max` is reachable through the map.

## Harness

`harness` says which agent harness runs the sessions of the connection: `claude-code` (the only one that works) and the placeholders `pi`, `junie`, `codex`. The Connections dialog shows the harness as a read-only row; an API save that names a placeholder is refused with a plain "not supported yet" message. Adding a real harness later means flipping the table in `src/agents/connections.ts` and adding an adapter; the schema does not change.

## Squads

![The Squads dialog: one row per squad, the default radio, the dim summary lines](screenshots/squads-list.png)

A **squad** says how the arbiter and its agents of a workspace run: the role pool, the logists, the cost ceiling. A workspace belongs to one squad (`WorkspaceMeta.squadId`); several workspaces may share one.

Resolution: the workspace's own id, else the file's `defaultSquadId`, else the first squad. An unknown id (hand edit, restored archive) counts as no choice.

Changing a workspace's squad stops all its sessions and starts fresh ones (the note names the squad); the conversations do not survive, files and worktrees do.

Editing the squads file while the server runs (Squads dialog or on disk) needs no restart for the file itself: every spawn reads it live. A Squads dialog save also pushes the fresh role list into every live session's spawn tool at once, so the next spawn of a new role goes through. A disk edit (no save route) reaches the live session on its next message: the arbiter and the leads of each workspace whose squad changed get a `[squad]` note naming the file to reread, and the same message refreshes their spawn tool, because the role list and logist roster a live session remembers went stale with the edit. A workspace on an untouched squad gets no note.

A model id changed on a role, a logist or the arbiter block re-lifts the sessions still running the old id: they stop the way a stop_agent stops (worktree and entry stay, a working turn is interrupted), the next send or spawn starts a fresh session on the new model, and the arbiter is told which agents were re-lifted and why. Nothing is lost beyond the session context: worktrees, task memory folders and the squad config survive. A model picked explicitly per agent (the sidebar picker) is never touched by a squad edit.

Squad fields:

- `id`, `name`
- `costCeilingUsd`: see [Cost](#cost)
- `arbiter`: `{connection?, model, effort}`; absent = the Anthropic login with the default model (sonnet) at medium effort
- `limits`: `{maxTurns, maxBudgetUsd}`, defaults 1000 and 50, see [HARNESS.md](HARNESS.md#session-limits)
- `reset`: `{saveTimeoutMs}` only, default 120000; the reset bounds themselves live on the model entry
- `skills`: the squad's attached skills, see [Skills](#skills)
- `roles` and `logists`

Top-level file fields besides `squads`:

- `defaultSquadId`
- `plugins`: the plugin ids every agent session loads
- `logistIdleTtlMinutes`: default 30
- `maxLiveLogists`: default 8
- `agentIdleTtlMinutes`: default 90; minutes a regular agent may sit idle before the server stops its session, `0` turns the sweep off, see Roles
- `mcpServers`: the MCP catalog, see [Logists](#logists)
- `contextPrompts`: `{<connection id>: <text>}`, one context text per connection. The server appends the text to the system prompt of every role and logist session running on that connection, as its own block after the role's or logist's own step prompt; the arbiter never gets it, and a role-less spawn does not either. Read at each session start, so an edit applies to the next session, and never stored on the agent (a reused pipeline agent compares its stored step prompt, which stays without the text). Every key must name a connection in `connections.json` (a dangling key stops the boot), or the reserved id `@login`: the built-in Anthropic login's own prompt, what a role or logist under no connection reads.
- The Connections dialog edits the text in the **Context prompt** section of a stored connection and of the login pane alike (after Effort map, the Squads System-prompt look with its live 4000-character counter and Reset to default): the dialog's single SAVE writes it with the connection, and the login pane's SAVE writes it into the `@login` key. An emptied field deletes the key, and deleting the connection removes its key too, so no stale key survives to stop the next boot. The `@login` id itself is immortal: a delete of it is a no-op.

![The squad edit dialog: the General tab with the arbiter, the ceiling and the limit chips](screenshots/squad-edit.png)

Guards:

- A squad delete is refused while a live workspace uses it (the message lists the workspace names) and for the last squad ("Cannot delete the last squad. Every workspace needs one.").
- A connection delete is refused while any squad role or logist names it (the message lists the squads with their roles and logists).
- A refused squad save shows its message inside the button bar at the bottom of the edit dialog, and a duplicate id message names the exact conflicting id.
- Deleting the default squad clears the mark; the first squad is the default then.

## Roles

![The Roles tab: five roles on the Anthropic login, the custom one expanded, its Id/Label/Base grid and effort-map line](screenshots/squad-roles.png)

A **role** is one slot of the spawn pool: `{id, label?, description, connection?, model, effort?, base?, prompt?, skills?, tools?, disabled?}`.

- `id` is the address: what `spawn_agent` names and what pipeline steps name. `label` is the user-facing name, any language (for example Scout).
- `description` tells the arbiter what the role is for; it is shown in the spawn tool.
- `connection` + `model`: which connection and which model id the role runs on. Left out: the built-in Anthropic login. `model` must be one of that connection's model ids, or, under the login, one of the login catalog's ids (validated at load and save).
- `effort`: low, medium or high, sent through the connection's effort map.
- `base`: one of the canonical kinds `searcher, coder, vision, planner, reviewer`, or absent for a custom role. It appends a one-line hint to the spawned agent's system prompt and marks `vision` roles for the [sees images] tag of the tool list.
- `prompt`: optional system prompt for agents spawned under this role. When set it is the full prompt (the base hint does not apply); when empty the base hint alone applies.
- `skills`: the role's own allow-set of skills, picked from the squad's attached list (the Skills picker of the role form, which offers that list without the repo's own `jarvis-skills` group: those house-keeping skills instruct arbiter/logist-only tools a role session never has, so the form never offers them, while an array that names one by hand still applies). Left out, the role loads the squad's attached skills; a name the squad does not attach never loads, whatever this lists. See [Skills](#skills).

![The Skills picker of the role form, open: the offered names in ascending alphabetical order, no house-keeping skill among them](screenshots/squad-role-skills-open.png)
- `tools`: the role's allow-list of built-in session tools (`Read`, `Bash`, `Grep`, ...), edited as one comma-separated Tools field of the role form. An agent spawned under the role can use only the named tools, so its session prompt lists just them; left out or empty means the full default tool set. The Jarvis tools (the board, reports and the like) are not built-in and ride along either way. This is not the logist `tools` field, which names MCP servers from the catalog; a logist's own built-in allow-list is its `agentTools` (see [Logists](#logists)).
- `disabled`: turns the role off for the squad. The spawn role list omits it and `spawn_agent` refuses it; a live agent already spawned under it is untouched. The edit card carries the Enabled switch (checked while the member works), the collapsed row greys with a Disabled chip, and a workspace can force the role on or off for itself alone (see [Squad](#squad)).

The logist card's **DUPLICATE AS ROLE** button copies the fields a role shares with the logist (id, label, description, connection, model, effort, prompt) into a new role of the same draft and opens it on the Roles tab, silently dropping scope, mode and the logist's MCP `tools`, while its built-in `agentTools` list crosses over into the role's own `tools` allow-list (the same list under its role name); the suggested id `<logist id>-role` grows a number suffix while it is taken, and the logist stays.

![The System prompt section of a role form: the base-hint default and its character counter](screenshots/squad-role-prompt.png)

The canonical six (searcher, coder, reviewer, vision, planner, advisor) are the template, not a limit; add any number of your own.

A regular agent (any role) that sits idle or in error for `agentIdleTtlMinutes` (default 90) is stopped by a 30 s server sweep; the next message resumes its transcript. `0` turns the sweep off, an out-of-range value falls back to the default, and the file is re-read on every sweep, so an edit needs no restart.

## Logists

![The Logists tab: collapsed summary rows with id, description and meta line](screenshots/squad-logists.png)

A **logist** is a long-lived named support agent the arbiter messages by id instead of spawning per task: `{id, label?, description, connection?, model, effort?, scope, mode?, tools?, agentTools?, prompt?, rules?, disabled?}`. The example squad ships `git-ops` (git housekeeping), `counsel` (an independent second opinion on hard decisions) and `browser` (the shared Playwright browser); `git-ops` and `counsel` are the built-in templates (`src/agents/logist-templates.ts`) the Squads dialog offers in its "Add from template" picker.

- **Stable address**: the logist id itself. `send_to_agent('git-ops')` resolves to the current session; `list_agents` shows logists with their label. The arbiter never spawns a logist, records its id in status.md or restarts it on limits.
- **Lazy spawn**: nothing at boot. The first `send_to_agent` to the id spawns a normal agent under the hood (own worktree when the workspace project is a git repo; squad logist `prompt` as system prompt; its own model, effort and connection; never a lead). A second send reuses the live session.
- **Scope**: `workspace` (default) = one live session per (squad, logist, workspace); its cwd is its own worktree `worktrees/<logist id>-<hash8 of the workspace id>` (the workspace project itself when it is not a git repo), exactly the binding of git-ops. `server` = one session shared by all workspaces of the squad, owned by the first workspace that used it, no worktree (its state is its MCP server, not a folder). A shared session can bleed context across workspaces, so a server-scope logist prompt must treat tasks as stateless.
- **Idle TTL**: a logist with no turn in flight and no write to it for `logistIdleTtlMinutes` (default 30, squad-file global) is stopped (the SDK session ends, the agent entry keeps its worktree). A server sweep runs every 30 s.
- **Mode** (`mode`, default `default`): `default` reuses the live session for every message until the idle TTL stops it. `fresh` never reuses: every message stops the previous session and starts a new one over the same entry and worktree (the built-in `counsel` template; a turn in flight keeps the session until it reports). `alwaysOn` starts on its first message like any other logist, then skips the TTL: once running it is never stopped for idling. A logist written with `alwaysOn: true` or `false` instead of `mode` is read as mode `alwaysOn` or `default`.
- **Rules** (`rules`, optional): the arbiter-facing usage law of the logist, one or two sentences beside its description. The arbiter's logist roster appends it to the row as `Rules: ...` and its header says each row's rules are binding, so what to send the logist and its lifecycle limits ship from the same config value the server runs. It never reaches the logist's own session (that is what `prompt` is for), and an entry without it renders its row exactly as before. The built-in `git-ops` and `counsel` templates ship their rules.
- **Hard cap**: at most `maxLiveLogists` (default 8) live logist sessions server-wide. A spawn over the cap is refused with a plain message to the arbiter that lists the live logists with their workspaces, so the arbiter can stop one (cross-workspace `stop_agent` reaches a shared server-scope logist; a workspace-scope one only from its own workspace). Reuse of an already-live logist is never refused. Regular roles are never counted.
- **Respawn**: a fresh SDK session, no resume, no seed; the logist prompt is static and self-contained. What survives a respawn: the worktree and branch, and the event log lines. A respawn reuses the stopped entry and its existing worktree (no new entry, no new worktree per cycle).
- **Removal**: deleting the logist from the squads file (Squads dialog or by hand) releases its registry entry at the next write or within the 30 s sweep: a live session is stopped, and the leftover agent node can then be deleted. While an entry exists, deleting the agent is refused with a pointer at `stop_agent`.
- **MCP** (`tools`): the squad file holds an `mcpServers` catalog `{name: {command, args}}` (the example file holds the Playwright browser server). A logist lists catalog names in the MCP field of its form, which writes `tools`; its session gets exactly those MCP servers and the matching `mcp__<name>` allowed tools. Regular agents and the arbiter get no extra MCP servers by default: a squad that wants browser access for everyone defines the browser logist.
- **Tools** (`agentTools`): the logist's allow-list of built-in session tools (`Read`, `Bash`, `Grep`, ...), edited as one comma-separated Tools field of the logist form, exactly a role's. Its sessions can use only the named tools, so their prompt lists just them; left out or empty means the full default tool set, and the Jarvis MCP tools ride along either way. This is not the `tools` field above, which names MCP servers.
- **Disabled** (`disabled`): turns the logist off for the squad. `send_to_agent` and `stop_agent` refuse it, the arbiter's roster omits it, and its registry entry with a live session stays until the session stops on its own (disabling never stops anything). The edit card carries the Enabled switch (checked while the member works), the collapsed row greys with a Disabled chip, and a workspace can force the logist on or off for itself alone (see [Squad](#squad)).

## Skills

The **Skills** tab of the squad edit dialog (between Logists and Tools) is the one place a skill gets enabled or disabled for the squad: every skill the catalog finds gets its own row with a switch, and a switch off means no session of the squad loads that skill.

![The Skills tab of the squad edit dialog: the catalog grouped by source, every group folded, the master switch on each group head, the repo's jarvis-skills group read-only](screenshots/squad-skills.png)

- The catalog lists the attachable skills found on disk: the skills of the plugin ids the file's top-level `plugins` lists (plugin-qualified names like `caveman:caveman-review`) and the user skills folder of the Claude CLI config dir (bare names). A skill of a plugin the file does not list, or a folder without a `SKILL.md`, does not appear. The CLI's own built-in skills are not enumerable and stay out.
- The switches write the squad's `skills` field: the attached list. Left out entirely (a squad that never opened the tab), no skill is attached and the squad's sessions run with no skills at all.
- Who loads the attached skills: the arbiter (always together with its built-in `jarvis-skills`, which are not listed and cannot be turned off) and every role without its own `skills` set. A role's own set (the Skills picker of its form) narrows the attached list; a name the squad does not attach never loads. Logists run without skills.
- An allow-list is context control, not a sandbox: an unlisted skill is hidden from the session's skill listing and the Skill tool rejects it, but its files stay on disk and readable.
- A squad or role naming a skill the catalog does not know (a plugin update renamed or dropped it) prints a boot warning and loads nothing for that name.

## Squad

The **Squad** tab of **Workspace setup** (right-click a workspace tab) overrides the disabled flags of the squad's roles and logists for that one workspace: each member carries a Follow / On / Off choice.

- **Follow** (the default) keeps the squad's own flag, whatever the Enabled switch of the edit card says.
- **On** and **Off** force the member for this workspace only: On runs a squad-disabled member here, Off turns a squad-enabled one off here.
- The chain applies live at every refusal point (`memberEnabled`): the workspace choice wins over the squad flag, no restart follows a save. A row resolved off greys like the squad dialog's disabled card.
- The map saves through `PATCH /api/workspaces/members` and lives on the workspace registry; an empty map clears every override. Ids of members the squad no longer defines are inert until the squad names them again.

![The open logist form with its Tools dropdown and the template picker](screenshots/squad-logist-tools-open.png)

## Cost

What a turn costs (the rules behind every cost number in Jarvis):

- A model entry with `pricing` is priced: the server computes each turn's cost from the SDK usage, input tokens x `inputUsdPerMtok` / 1e6 + output tokens x `outputUsdPerMtok` / 1e6 + cache-read tokens x `cacheReadUsdPerMtok` / 1e6.
- `cacheReadUsdPerMtok` left out defaults to 10 percent of the input price.
- The provider's own `total_cost_usd` is ignored for gateway models.
- A gateway model without pricing costs $0: LiteLLM's own cost guesses are not trusted.
- Exception: a turn through the built-in Anthropic login uses the SDK's `total_cost_usd`, which carries the real Anthropic dollars, unless the login's model entry carries `pricing` (a priced login entry counts like a gateway's).

Session budget (squad `limits.maxBudgetUsd`, default 50): the graceful stop. At 80% the pump injects one wrap-up notice into the agent's next turn (commit, report, stop itself); at 100% the session stops at a turn boundary, granting exactly one wrap-up turn per session. The full rule set, including the SDK backstop and how unpriced models and the login behave, lives in [HARNESS.md](HARNESS.md#session-limits).

- **Squad ceiling** (`costCeilingUsd`, default 50, `0` = off): economic, per workspace (each workspace's own total against its squad's ceiling). At 80% one warning; at 100% new spawns are refused with a message naming the squad. It never kills anything: running agents go on.
- The per-agent `costUsd`, `removedUsd` (the spend of deleted agents), the workspace total and the $10 per-agent budget alert all follow the rules above.

## Status and health

![The status strip: the via line with the squad and connection, and the health dot](screenshots/status-bar.png)

- The status bar shows `via <squad label> (connection name)` or `via <squad label> (Anthropic login)`; a click opens the Squads dialog (the same dialog as the Settings menu, its radio picking the squad of the open workspace).
- The health dot shows the outcome of recent real runs through the connection of the open workspace, keyed by connection:
  - gray = nothing ran through it yet
  - green = last run ok
  - yellow = slow or rate limited
  - red = auth, network or server error

  Bad prompts, tool errors and aborted runs change nothing. There is no status page feed and no automatic probe: nothing polls on its own.
- An explicit click runs `POST /api/connections/probe {ws}`: one maxTurns-1, no-tools call through that connection, using the searcher role of the open workspace's squad (base `searcher`, else the first role; the squad of the workspace, never the default squad). While it runs the dot is a spinner; the outcome lands like a real run. `GET /api/health` (SSE) sends the same per-connection outcome map on change.
- **TEST CONNECTION** in the connections dialog sends one 1-token request per model entry to `<baseUrl>/v1/messages` (15 s timeout each) and reports ok, status, the model the gateway answered with, and the cache token fields of the answer when the gateway returns them (the LiteLLM `cache_control` transparency check, below). It runs on the values in the form and saves nothing; an empty key with an id reuses the stored key for the call only. The login pane's button is disabled: there is no endpoint to test. A click clears the previous answers and the button turns into a lone spinning glyph while the probe runs; extra clicks are ignored, and an answer that arrives after you switched rows is dropped, so it never paints another connection's rows.

## The cache-stable seed invariant

The reset rebuilds a session from a seed; SDK auto-compact stays as the fallback only. The seed stays cache-stable when three things hold:

1. The event log is append-only: the log is the source of truth, a restart replays it, nothing is edited in place.
2. The same system prompt across turns: role prompts are static texts from the squad file, not rendered per turn.
3. The same tool set across turns: the MCP servers and allowed tools of a session are fixed at spawn time.

Compaction breaks the prompt cache: a compacted session re-reads its whole context on the next turn, so a pipeline of unpriced models still pays in latency what it saves in tokens. That is the accepted trade for the RAM win of the idle TTL.

## The LiteLLM cache_control transparency note

A gateway must forward Anthropic prompt caching to count. `testConnection` reports the `cache_creation_input_tokens` and `cache_read_input_tokens` of each probe answer. A 0 (or absent fields) on a gateway that claims caching means the gateway strips the `cache_control` blocks: cache reads never happen, every turn pays full input price. The `pricing` block then still counts the cache-read tokens at `cacheReadUsdPerMtok`, so the reported cost stays honest, but the latency win is gone. Fix the gateway (LiteLLM: enable the Anthropic passthrough of cache_control), then test again.

## Example

One LiteLLM connection with an effort map and one priced connection, as `connections.json`:

```json
{
  "version": 1,
  "connections": [
    {
      "id": "company-gateway",
      "name": "Company gateway",
      "baseUrl": "https://llm.example.com",
      "apiKey": "sk-gateway-token",
      "harness": "claude-code",
      "models": [
        {
          "id": "glm-5.4",
          "capabilities": { "vision": true },
          "contextWindow": 1000000,
          "reset": { "softPercent": 50, "hardPercent": 75 },
          "pricing": { "inputUsdPerMtok": 0.5, "outputUsdPerMtok": 2, "cacheReadUsdPerMtok": 0.05 }
        }
      ],
      "effortMap": { "low": "low", "medium": "high", "high": "max" }
    },
    {
      "id": "anthropic-direct",
      "name": "Anthropic direct",
      "baseUrl": "https://api.anthropic.com",
      "apiKey": "sk-ant-...",
      "harness": "claude-code",
      "models": [
        {
          "id": "claude-sonnet-5-5",
          "capabilities": { "vision": true },
          "contextWindow": 200000,
          "reset": { "softPercent": 50, "hardPercent": 75 },
          "pricing": { "inputUsdPerMtok": 3, "outputUsdPerMtok": 15 }
        }
      ]
    }
  ]
}
```

A squad naming them, and the full canonical example (auto-written as `squads.json` on first start): `templates/squads/squads.example.json`. Field rules of both files: `src/agents/connections.schema.json` and `src/agents/squads.schema.json`.
