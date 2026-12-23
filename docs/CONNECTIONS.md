# Connections and squads

How Jarvis and its agents reach an LLM, and how the arbiter's team is put together. Two files drive it:

- `connections.json` at `$XDG_CONFIG_HOME/jarvis/connections.json` (default `~/.config/jarvis`), mode 0600: the gateways and their API keys. The schema is `src/agents/connections.schema.json`. A missing file means only the built-in **Anthropic login** of this computer is used (the file may also exist holding just the login record, no gateways).
- `squads.json` at `$XDG_DATA_HOME/jarvis/squads.json` (default `~/.local/share/jarvis`): the squads (role pool, logists, cost ceiling). The schema is `src/agents/squads.schema.json`. A missing file is auto-created from `templates/squads/squads.example.json` with one log line.

Every property of both schemas has a `title`, a `description` and an `x-allowed` line: the file says what it accepts. The dialogs write both files; a hand edit applies to the next session start (both files are re-read at every use, never cached). A must-have fault stops the server before it listens with a plain message; anything else wrong prints one warning and its default is used. Every API write validates first: a bad edit is refused to the caller, never written.

The code: `src/agents/connections.ts` (the connection store), `src/agents/squads.ts` (the squad store), `src/agents/logists.ts` (the logist lifecycle), `src/agents/agents-roles.ts` (role resolution and clamping). Internals: [ARCHITECTURE.md](ARCHITECTURE.md).

## Connections

A **connection** is one gateway that speaks the Anthropic protocol through a proxy (LiteLLM and similar), or the built-in Anthropic login (no connection at all). Fields per connection: `id` (what squads name), `name` (shown in the UI), `baseUrl` (the proxy root; a trailing `/` or `/v1` is stripped, Claude Code adds `/v1/messages` itself), `apiKey` (the bearer token), `harness` and `models` (below). The key is required: a gateway needs a token. The file keeps mode 0600 in a 0700 directory, written through a temp file and rename; secrets belong to config, not to the data dir that travels with archives and test runs.

Key handling: the API and UI never return the key (`hasKey` and the last 4 characters only). An update with an empty `apiKey` keeps the stored one (an API-level rule, not a schema rule). The key appears only in the env of a session and in the `Authorization` header of a test request; test results and error texts have it replaced by `***`.

Env injection: a session started under a connection gets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ENABLE_TOOL_SEARCH=true`, in the process env and in `settings.env` merged over the user settings (the CLI lets `~/.claude/settings.json` env win over the process env). Before that every `ANTHROPIC_*` variable, `CLAUDE_CODE_OAUTH_TOKEN` and every `CLAUDE_CODE_USE_*` flag is removed from both copies, and the user `apiKeyHelper` is dropped, so no leftover login, token or backend beats or mixes with the gateway. With no connection (Anthropic login) the env and settings are exactly as before. Each session remembers the connection it started under (`connectionKey()`, `id|baseUrl`): a stored session id is never resumed under another endpoint.

The top-level `claudePath` replaces the old `JARVIS_CLAUDE_PATH` env: where the claude binary of the harness is, instead of the one on PATH. The value `bundled` uses the copy inside the SDK package.

There is no default connection any more: the squad of a workspace picks the connection of its arbiter, roles and logists. An agent spawned without a role runs on the workspace's own connection choice, else the squad arbiter's connection; a spawn, a logist spawn and a send that would start a session (the arbiter's own path included) are refused up front when the resolved connection does not serve the model it would run, the login's catalog included. The squads file is validated the same way at boot: an arbiter, role or logist naming a model its connection, or the login catalog, does not serve does not start.

## The Anthropic login and its settings record

The built-in **Anthropic login** is not a stored connection: it is the absence of one (its key is the empty string), it runs under your own Claude CLI login with its own model catalog (seeded on first boot with haiku, sonnet, opus and whatever your squads name), and `resolveConnection` with no picked id keeps meaning "login, no connection". Its row in the Connections dialog opens its own pane: read-only identity rows (what it is, auth, harness, health, which squads use it), a read-only endpoint block, the same editable models table a stored connection has, and one editable **Settings** block. SAVE writes the models table and that block into the top-level `login` record of `connections.json`, through its own route (`/api/connections/login/update`), never through the connection CRUD:

- `effortMap`: like a connection's, applied to every session that runs under no connection (all roles, the arbiter, quick asks and probes).
- `models`: the model catalog, one entry per model with the same fields a connection model entry carries (id, label, capabilities, context window, reset, pricing). An entry with only an id is stored: the id is the catalog value. The catalog is what an arbiter, role or logist under no connection may name; a model a squad names cannot be removed (the refusal lists the squads), and the last id never. An absent or empty record enforces nothing, and a boot seed adopts haiku, sonnet and opus plus every model string the squads file names under no connection, all capabilities true. The arbiter's reset bounds read the entries like a connection's model entry; without a value the session-reported window and the 50 / 75 percent defaults apply.

The record is never a Connection: it gains no id, name, baseUrl, apiKey or harness, and the connections array never holds it. An all-empty save of a record without models removes it.

## Models

Each connection lists the models its gateway serves, one entry per model:

- `id`: the model name exactly as the gateway knows it (for example `claude-sonnet-5-5` or a self-hosted name). Passed to the SDK unchanged. For the Anthropic login the id must be one of its catalog; an id the installed claude CLI does not know fails at the CLI itself, and an alias resolves to the newest release that CLI knows (update the CLI, or write the explicit id).
- `label`: optional short name the UI shows instead of the id (the agent card metadata, the node status lines, the model pickers and the squad role summaries). Without it, or blank, the id is shown as before. Where a label replaces the id, the id stays reachable in the tooltip of the agent card and the graph node; the Connections dialog always shows both. Edited per model in its models table; what squads and roles store is always the id.
- `capabilities.vision`: true when the model can read screenshots and photos. Boot validation refuses a base-vision role on a model without it, and the role lines carry a `[sees images]` marker that tells the arbiter where image tasks may go; nothing hard-blocks an image Read at runtime.
- `capabilities.websearch`: true when the model may use the WebSearch tool; a session of a model without it runs without web search (withheld at session start; a live `/config` model switch applies at the next session).
- `contextWindow`: the model's context window in tokens. The reset percents apply to it. Without it the session-reported window is used.
- `reset`: `{softPercent, hardPercent}`, integer percents of the context window, defaults 50 and 75, soft lower than hard (a cross-field rule checked at boot and at every save). The soft bound waits for a calm moment, the hard bound resets at the next result. When neither a declared window nor a session-reported window is known, the flat internal defaults 150000/200000 remain. Reset bounds live here, on the model entry, never on a squad or role.
- `pricing`: what one million tokens cost in US dollars: `inputUsdPerMtok`, `outputUsdPerMtok` and optional `cacheReadUsdPerMtok` (left out: 10 percent of the input price). Without this block the model costs nothing in Jarvis (see Costs below).

## effortMap

`effortMap` translates the Jarvis efforts `low`, `medium`, `high` into the words this provider understands. Without it the words pass through unchanged. Example for Qwen: `{low: "low", medium: "high", high: "max"}`. The mapped word goes into the SDK's `options.effort` at session start and into `applyFlagSettings` at a live `/config` change. The squad edit dialog shows the effect of the map on every Effort select (arbiter, role form, logist form): the value reads "medium -> 'high'" with the sent word, a muted line under the select states the whole sentence ("medium sends 'high' to <connection>"), a hover or focus popover shows the whole map with a link that opens the Connections dialog, the role summary rows gain a "sends 'X'" suffix only where the map changes the word, and a read-only "Effective efforts" block at the bottom of the General tab lists every arbiter, role and logist mapping, pass-throughs and no-map connections included. The Jarvis vocabulary itself is only low, medium and high everywhere (spawn roles, squad file, pipeline steps, UI pickers); a provider's `max` is reachable through the map.

## Harness

`harness` says which agent harness runs the sessions of the connection: `claude-code` (the only one that works today) and the placeholders `pi`, `junie`, `codex`. The stubs are selectable-but-disabled in the UI and refused at save with a plain "not supported yet" message. Adding a real harness later means flipping the table in `src/agents/connections.ts` and adding an adapter; the schema does not change.

## Squads

A **squad** says how the arbiter and its agents of a workspace run: the role pool, the logists, the cost ceiling. A workspace belongs to one squad (`WorkspaceMeta.squadId`); several workspaces may share one. Resolution: the workspace's own id, else the file's `defaultSquadId`, else the first squad; an unknown id (hand edit, restored archive) counts as no choice. Changing a workspace's squad stops all its sessions and starts fresh ones (the note names the squad); the conversations do not survive, files and worktrees do.

Squad fields: `id`, `name`, `costCeilingUsd` (below), `leadMaxEffort` (the highest effort a lead may give its sub-agents, default medium), `arbiter` (`{connection?, model, effort}`; absent = the Anthropic login with the default model at medium effort), `limits` (`{maxTurns, maxBudgetUsd}`, defaults 1000 and 50, see [HARNESS.md](HARNESS.md#session-limits)), `reset` (`{saveTimeoutMs}` only, default 120000; the reset bounds themselves live on the model entry), `roles` and `logists`.

Top-level file fields besides `squads`: `defaultSquadId`, `plugins` (the plugin ids every agent session loads, the old `JARVIS_PLUGINS` env), `logistIdleTtlMinutes` (default 30), `maxLiveLogists` (default 8), `agentIdleTtlMinutes` (default 90; minutes a regular agent may sit idle before the server stops its session, `0` turns the sweep off, see Roles) and `mcpServers` (the MCP catalog, below).

Guards: a squad delete is refused while a live workspace uses it (the message lists the workspace names) and for the last squad ("Cannot delete the last squad. Every workspace needs one."). A connection delete is refused while any squad role or logist names it (the message lists the squads with their roles and logists). Deleting the default squad clears the mark; the first squad is the default then.

## Roles

A **role** is one slot of the spawn pool: `{id, label?, description, connection?, model, effort?, base?, prompt?}`.

- `id` is the address: what `spawn_agent` names and what pipeline steps name. `label` is the user-facing name, any language (for example Разведчик).
- `description` tells the arbiter what the role is for; it is shown in the spawn tool.
- `connection` + `model`: which connection and which model id the role runs on. Left out: the built-in Anthropic login. `model` must be one of that connection's model ids, or, under the login, one of the login catalog's ids (validated at load and save).
- `effort`: low, medium or high, sent through the connection's effort map.
- `base`: one of the canonical kinds `searcher, coder, vision, planner, reviewer`, or absent for a custom role. It drives the lead clamp rank (searcher 0, coder 1, vision 1, planner 2, reviewer 3; a lead can spawn only roles at or below its own base rank, a role without a base is not clamped) and appends a one-line hint to the spawned agent's system prompt.
- `prompt`: optional system prompt for agents spawned under this role. When set it is the full prompt (the base hint does not apply); when empty the base hint alone applies. It replaces the old `templates/agents/*.md` files, which are gone.

The canonical six (searcher, coder, reviewer, vision, planner, advisor) are the template, not a limit; add any number of your own.

A regular agent (any role) that sits idle or in error for `agentIdleTtlMinutes` (default 90) is stopped by a 30 s server sweep; the next message resumes its transcript. `0` turns the sweep off, an out-of-range value falls back to the default, and the file is re-read on every sweep, so an edit needs no restart.

## Logists

A **logist** is a long-lived named support agent the arbiter messages by id instead of spawning per task: `{id, label?, description, connection?, model, effort?, scope, mode?, tools?, prompt?}`. The example squad ships `git-ops` (git housekeeping), `counsel` (an independent second opinion on hard decisions) and `browser` (the shared Playwright browser); `git-ops` and `counsel` are the built-in templates (`src/agents/logist-templates.ts`) the Squads dialog offers in its "Add from template" picker.

- **Stable address**: the logist id itself. `send_to_agent('git-ops')` resolves to the current session; `list_agents` shows logists with their label. The arbiter never spawns a logist, records its id in status.md or restarts it on limits.
- **Lazy spawn**: nothing at boot. The first `send_to_agent` to the id spawns a normal agent under the hood (own worktree when the workspace project is a git repo; squad logist `prompt` as system prompt; its own model, effort and connection; never a lead). A second send reuses the live session.
- **Scope**: `workspace` (default) = one live session per (squad, logist, workspace); its cwd is its own worktree `worktrees/<logist id>-<hash8 of the workspace id>` (the workspace project itself when it is not a git repo), exactly the binding of git-ops. `server` = one session shared by all workspaces of the squad, owned by the first workspace that used it, no worktree (its state is its MCP server, not a folder). A shared session can bleed context across workspaces, so a server-scope logist prompt must treat tasks as stateless.
- **Idle TTL**: a logist with no turn in flight and no write to it for `logistIdleTtlMinutes` (default 30, squad-file global) is stopped (the SDK session ends, the agent entry keeps its worktree). A server sweep runs every 30 s.
- **Mode** (`mode`, default `default`): `default` reuses the live session for every message until the idle TTL stops it. `fresh` never reuses: every message stops the previous session and starts a new one over the same entry and worktree (the built-in `counsel` template; a turn in flight keeps the session until it reports). `alwaysOn` starts on its first message like any other logist, then skips the TTL: once running it is never stopped for idling. A file from before the mode field carries `alwaysOn: true` or `false` instead and is read as mode `alwaysOn` or `default`.
- **Hard cap**: at most `maxLiveLogists` (default 8) live logist sessions server-wide. A spawn over the cap is refused with a plain message to the arbiter that lists the live logists with their workspaces, so the arbiter can stop one (cross-workspace `stop_agent` reaches a shared server-scope logist; a workspace-scope one only from its own workspace). Reuse of an already-live logist is never refused. Regular roles are never counted.
- **Respawn**: a fresh SDK session, no resume, no seed; the logist prompt is static and self-contained. What survives a respawn: the worktree and branch, and the event log lines. A respawn reuses the stopped entry and its existing worktree (no new entry, no new worktree per cycle).
- **Removal**: deleting the logist from the squads file (Squads dialog or by hand) releases its registry entry at the next write or within the 30 s sweep: a live session is stopped, and the leftover agent node can then be deleted. While an entry exists, deleting the agent is refused with a pointer at `stop_agent`.
- **Tools**: the squad file holds an `mcpServers` catalog `{name: {command, args}}` (the example file holds the Playwright browser server). A logist lists catalog names in `tools`; its session gets exactly those MCP servers and the matching `mcp__<name>` allowed tools. Regular agents and the arbiter get no extra MCP servers by default: the per-session Playwright mount is gone; a squad that wants browser access for everyone defines the browser logist.

## Cost

- **Per turn**: when the model entry has `pricing`, the server computes each turn's cost from the SDK usage (input tokens x inputUsdPerMtok / 1e6 + output tokens x outputUsdPerMtok / 1e6 + cache-read tokens x cacheReadUsdPerMtok / 1e6; `cacheReadUsdPerMtok` defaults to 10 percent of the input price). The provider's own `total_cost_usd` is ignored. Without pricing the turn costs $0, with one exception: a turn through the built-in Anthropic login uses the SDK's `total_cost_usd`, which carries the real Anthropic dollars, unless the login's model entry carries `pricing` (a priced login entry counts like a gateway's). Unpriced gateway models stay $0: LiteLLM's own cost guesses are not trusted.
- **Session budget** (squad `limits.maxBudgetUsd`, default 50): the graceful stop. At 80% the pump injects one wrap-up notice into the agent's next turn (commit, report, stop itself). At 100% the session stops at a turn boundary, granting exactly one wrap-up turn per session. The SDK's own `maxBudgetUsd`, set 50% above the squad limit, stays as a backstop, so a single huge turn that jumps past both still ends the session mid-turn; a connection model entry without real pricing runs without the SDK backstop (the SDK prices it from its own table and would kill a session jarvis counts as $0), while the built-in Anthropic login always keeps it. Unpriced models never trip the graceful stop either. Restarting the agent resets the counter.
- **Squad ceiling** (`costCeilingUsd`, default 50, `0` = off): economic, per workspace (each workspace's own total against its squad's ceiling). At 80% one warning; at 100% new spawns are refused with a message naming the squad. It never kills anything: running agents go on.
- The per-agent `costUsd`, `removedUsd`, the workspace total and the `$10` per-agent budget alert stay as before; only the source of the numbers changed.

## Status and health

- The status bar shows `via <squad label> (connection name)` or `via <squad label> (Anthropic login)`; a click opens the squad picker.
- The health dot shows the outcome of recent real runs through the connection of the open workspace, keyed by connection: gray = nothing ran through it yet, green = last run ok, yellow = slow or rate limited, red = auth, network or server error. Bad prompts, tool errors and aborted runs change nothing. The Claude status page feed and the automatic probe are gone.
- An explicit click runs `POST /api/connections/probe {ws}`: one maxTurns-1, no-tools call through that connection, using the cheapest role of the open workspace's squad (base `searcher`, else the first role; the squad of the workspace, never the default squad). While it runs the dot is a spinner; the outcome lands like a real run. `GET /api/health` (SSE) sends the same per-connection outcome map on change.
- **TEST CONNECTION** in the connections dialog sends one 1-token request per model entry to `<baseUrl>/v1/messages` (15 s timeout each) and reports ok, status, the model the gateway answered with, and the cache token fields of the answer when the gateway returns them (the LiteLLM `cache_control` transparency check, below). It runs on the values in the form and saves nothing; an empty key with an id reuses the stored key for the call only. The login pane's button is disabled: there is no endpoint to test.

## The cache-stable seed invariant

The reset already rebuilds a session from a seed; SDK auto-compact stays as the fallback only. The seed stays cache-stable when three things hold:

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
          "id": "qwen3-max",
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
