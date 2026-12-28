// Scripted stand-in for the SDK's query(), loaded by the server when JARVIS_FAKE_SDK points here. No API, no network, no cost.
// Each incoming user message is a script, one command per line; other lines (board notes, reports) are ignored:
//   say <text>              assistant text; with includePartialMessages first streamed word by word as text deltas
//   pace <ms>               pause after each text delta of the later say lines, so the stream can be watched
//   sleep <ms>              keeps the turn running
//   tooldelay <ms>          every later tool result of this session is delayed by this after the tool's work (0 off),
//                            so a call is in progress on screen for a known wall time
//   slowinterrupt <ms>      the result of an interrupted turn takes this long
//   write <path> <content>  Write tool: really writes the file (path relative to the session cwd)
//   bash <command>          Bash tool: really runs the command in the session cwd
//   bg <command>            Bash tool with run_in_background: true: an immediate tool_result names the task id (bg-1...); the command does not run
//                            and a system background_tasks_changed level frame (the live-task set the server tracks) lists it
//   bashoutput <id>         BashOutput tool: returns the scripted output of that task id
//   bgwake <ms> <script>     <ms> after this turn's result the bg task completes: a system task_notification (the last bg task) is emitted, a
//                            background_tasks_changed level frame drops it from the live-task set, and the wake turn it causes runs, in the same shape as later
//   tool <name> <json>      calls an in-process MCP tool through an MCP client, e.g. tool mcp__jarvis__notes_message {"message":"x"}
//   tools <server>          says the tools/list of an in-process MCP server as one JSON line (name, description, inputSchema)
//   echo                    says the whole message as received, board notes and intercom prefix included; a message containing
//                           "[context reset]" (the server's seed for a reset arbiter) is echoed without this line
//   result                  says the text of the last tool command's result, error text included
//   usage <tokens>          the later assistant messages report this many input tokens; two more optional numbers
//                            set output and cache-read tokens the same way (priced-cost tests)
//   window <tokens>         the context window getContextUsage reports (default 200000)
//   rmodel <id>              the assistant messages and the init line report this model id (default claude-fake, or
//                            JARVIS_FAKE_SDK_MODEL), e.g. a suffixed runtime id like claude-fake[1m]
//   trailing                a session_state_changed idle message follows this turn's result, as the CLI sends with state events on
//   fold                    the sends that wait now run inside this turn: one result for several sends
//   later <ms> <script>     a turn nobody sent starts after <ms> (the SDK runs one on a background task), so a result comes without a push; it opens
//                           with a system/status requesting message and its first stream message follows 1500 ms later
//   savedelay <ms> [fold]   later turns that carry the server's save-notes request last <ms> (with fold, sends that arrive meanwhile run inside it)
//   savefail <subtype>      later turns that carry the server's save-notes request end with this error result (savefail off clears it)
//   resetusage <tokens>     the turn on a reset seed starts with this many tokens; shared by all sessions of the process, 0 switches it off
//   cost <usd>              the result reports this total_cost_usd; a resumed session starts from the total saved for its id (a file in XDG_DATA_HOME, so a test's data dir holds it)
//   fail <subtype>          ends the turn with an error result, e.g. fail error_during_execution; the session lives on
//   apierror <code> [text]  an assistant message with this error code (e.g. authentication_failed, unknown) and text, then an is_error result with that text, as the CLI ends a failed API call
//   apithrow <code>         an assistant message with this error code, then the query throws an unclassifiable error (no result), as the CLI does for an invalid API key
//   subapierror <code>      an assistant message with this error code from a sub-agent (parent_tool_use_id set); the turn itself goes on
//   option <name>           says "<name>=<the query option as JSON>", e.g. option resume
//   perm <name> <json>      asks options.canUseTool for a tool call, as the real SDK does for a call it cannot decide (AskUserQuestion always),
//                           then says "allow <updated input as JSON>" or "deny <message>"; runs nothing
// Every scripted tool call (write, bash, bg, bashoutput, tool, perm) first runs the Options PreToolUse hooks, as the
// real SDK does before the permission pipeline in every mode: write, bash, bg, bashoutput and tool model what auto
// mode allows without asking canUseTool; a hook deny ends the call (an error tool_result with the reason, a
// "deny <reason>" say, nothing runs).
// The message /compact (what the server sends for COMPACT) compacts instead: a compact_boundary, then an empty success result.
// Context: each other turn adds 30k tokens. getContextUsage 'full' counts what the session holds now; 'summary' reports the last
// response's usage, which after a compact is still the pre-compact size, as in the real SDK.
// A session whose XDG_DATA_HOME holds fake-sdk-reply-<id> answers each turn whose script says nothing (a pushed
// report, a plain user line) with the next block of that file, in order: blocks separated by a `---` line, each
// `<input> [output] [cacheRead]` on its first line, the said text below.
// The real SDK spawns the CLI process itself, and the server wraps that spawn (spawnClaudeCodeProcess) to learn the CLI pid, because a stop ends the CLI's children.
// JARVIS_FAKE_SDK_CHILD_CMD emulates the spawn: set, the fake session runs `sh -c $JARVIS_FAKE_SDK_CHILD_CMD` as its "CLI" through the wrap, so a test can put
// real background children behind an agent and expect its stop to end them. The query closing ends that process, as the SDK ends the real CLI.
// Messages come in the real SDK's order: system init, then per tool an assistant tool_use, the tool runs, a user tool_result; then the result.
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import type { query as sdkQuery, Query, SDKAssistantMessage, SDKMessage, SDKPartialAssistantMessage, SDKResultError, SDKResultMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

// Typed against the real SDK: a change in its message shapes breaks npm run check here, not only in production.
type Assistant = SDKAssistantMessage['message'];
type Usage = Assistant['usage'];

// Shared by all sessions of the process: set by the commands savedelay, savefail and resetusage.
const laterIds = new Set<string>(); // synthetic turns of `later`
let saveDelay = { ms: 0, fold: false }, saveFail = '', resetUsage = 0;

export const query: typeof sdkQuery = ({ prompt, options = {} }) => {
  const session_id = options.resume ?? randomUUID();
  // A plain string prompt (askQuick's one-shot probe) becomes the single message of an inbox, as the real SDK accepts it.
  const inbox = typeof prompt === 'string' ? (async function* () { yield { session_id, parent_tool_use_id: null, uuid: randomUUID(), type: 'user', message: { role: 'user', content: prompt } } as SDKUserMessage; })() : prompt;
  const totalFile = join(process.env.XDG_DATA_HOME || tmpdir(), `fake-sdk-total-${session_id}`); // the real SDK keeps the total in the transcript
  const modelFile = join(process.env.XDG_DATA_HOME || tmpdir(), `fake-sdk-model-${session_id}`); // the docs shots name each seeded session's own model
  const replyFile = join(process.env.XDG_DATA_HOME || tmpdir(), `fake-sdk-reply-${session_id}`); // the docs shots give a session's silent turns (a routed report no script line can answer) their own reply and usage
  const cwd = options.cwd ?? process.cwd();
  // The optional real process behind a fake session (the header block): the spawn wrap names it as the session's CLI, so a stop's /proc sweep finds its children.
  const fakeChild = process.env.JARVIS_FAKE_SDK_CHILD_CMD && options.spawnClaudeCodeProcess
    ? options.spawnClaudeCodeProcess({ command: 'sh', args: ['-c', process.env.JARVIS_FAKE_SDK_CHILD_CMD], cwd, env: process.env, signal: options.abortController?.signal ?? new AbortController().signal })
    : undefined;
  if (fakeChild) fakeChild.once('error', () => {}); // node emits an AbortError on the process when its signal aborts; without a listener it throws through abort(), while the real SDK's transport listens for it
  // The real SDK rejects with this when its abortController fires (stop, archive).
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(new Error('Claude Code process aborted by user'));
    if (options.abortController?.signal.aborted) fail();
    options.abortController?.signal.addEventListener('abort', fail);
  });
  aborted.catch(() => {});
  // interrupt(): the turn ends early with an error result that still carries the cost, as in the real SDK.
  // It ends only the running turn and does nothing when idle; queued messages still run.
  let interruptDelay = 0; // slowinterrupt: how long the interrupted result takes
  let toolDelay = 0; // tooldelay: how long every later tool result of this session takes after the tool's work
  let interrupted = false, inTurn = false, wake = () => {};
  let bgCount = 0; // bg: the task ids bg-1, bg-2... of this session
  const bgOutput = new Map<string, string>(); // bg: the output BashOutput returns per task id
  const bgLive = new Set<string>(); // bg: the live background tasks, as the real SDK's background_tasks_changed level frames report them
  const bgLevel = (): SDKMessage => ({ ...base, uuid: randomUUID(), type: 'system', subtype: 'background_tasks_changed', tasks: [...bgLive].map((task_id) => ({ task_id, task_type: 'bash', description: 'fake' })) });
  let bgWake: { ms: number; script: string; taskId: string } | null = null; // bgwake: the wake one ended background task causes after this turn
  let woken = Promise.resolve();
  let n = 0;
  let windowSize = 200_000, tokens = 0, lastUsage = 0, usageTokens = 0, outputTokens = 0, cacheReadTokens = 0, costUsd = Number(existsSync(totalFile) ? readFileSync(totalFile, 'utf8') : 0);
  let reportedModel = (existsSync(modelFile) ? readFileSync(modelFile, 'utf8').trim() : '') || process.env.JARVIS_FAKE_SDK_MODEL || 'claude-fake'; // rmodel: the model id the fake reports, like the runtime id a real session sends; a per-session file (the docs shots' seeded sessions, each named for its scene's model class) wins over JARVIS_FAKE_SDK_MODEL, so no "fake" id ever lands in a screenshot
  // The session's own answers to its silent turns, in order: blocks separated by a `---` line, each
  // `<input> [output] [cacheRead]` on its first line and the said text below. A pushed report or a plain
  // user line renders no command the loop can run, so without a queued block such a turn answers
  // nothing and a priced connection bills it $0.000; with one it speaks and carries that usage, the
  // way a real relay would. Every silent turn pops the next block.
  const defaultReplies: { usage: [number, number, number]; text: string }[] = [];
  if (existsSync(replyFile)) {
    for (const raw of readFileSync(replyFile, 'utf-8').split(/^---$/m)) {
      const block = raw.trim();
      if (!block) continue;
      const [head, ...body] = block.split('\n');
      const [i, o = '0', c = '0'] = head.trim().split(/\s+/);
      if (i) defaultReplies.push({ usage: [Number(i) || 0, Number(o) || 0, Number(c) || 0], text: body.join('\n').trim() });
    }
  }
  const base = { session_id, parent_tool_use_id: null };
  const assistant = (content: Assistant['content']): SDKAssistantMessage =>
    ({ ...base, uuid: randomUUID(), type: 'assistant', message: { id: `msg_fake_${++n}`, type: 'message', role: 'assistant', model: reportedModel, content, stop_reason: null, stop_sequence: null, container: null, context_management: null, diagnostics: null, stop_details: null, usage: { input_tokens: usageTokens, output_tokens: outputTokens, cache_read_input_tokens: cacheReadTokens } as Usage } });
  const result = (tool_use_id: string, text: string, is_error = false): SDKUserMessage =>
    ({ ...base, uuid: randomUUID(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id, content: text, is_error }] } });

  // One MCP client per in-process server, connected on first use: callTool runs the server's own input validation, as in the real SDK.
  const clients = new Map<string, Promise<Client>>();
  async function clientOf(server: string) {
    const cfg = options.mcpServers?.[server];
    if (cfg?.type !== 'sdk') throw new Error(`fake sdk: no in-process MCP server for ${server}`);
    if (!clients.has(server)) {
      const [ours, theirs] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'fake-sdk', version: '0' });
      clients.set(server, cfg.instance.connect(theirs).then(() => client.connect(ours)).then(() => client));
    }
    return clients.get(server)!;
  }
  async function mcp(name: string, args: Record<string, unknown>) {
    const [, server, toolName] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
    const out = await (await clientOf(server)).callTool({ name: toolName, arguments: args });
    return { text: (out.content as { text?: string }[]).map((c) => c.text ?? '').join('\n'), is_error: !!out.isError };
  }

  // The real SDK fires the Options PreToolUse hooks before the permission pipeline in every mode (auto included,
  // sub-agents included); a deny ends the call before anything runs, a hook that says nothing lets it go on.
  async function hookDenial(name: string, input: unknown, id: string): Promise<string | undefined> {
    for (const m of options.hooks?.PreToolUse ?? []) {
      if (m.matcher !== undefined && !new RegExp(m.matcher).test(name)) continue;
      for (const hook of m.hooks) {
        const out = await hook({ session_id, transcript_path: '', cwd, hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id }, id, { signal: options.abortController?.signal ?? new AbortController().signal });
        const decision = (out as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
        if (decision?.permissionDecision === 'deny') return decision.permissionDecisionReason;
      }
    }
  }

  // The real SDK reads sends as they come and reports how many still wait: read the inbox eagerly to count them.
  const waiting: SDKUserMessage[] = [];
  let arrived = () => {}, inboxDone = false;
  void (async () => { for await (const m of inbox) (waiting.push(m), arrived()); inboxDone = true; arrived(); })();
  async function nextMessage() {
    while (!waiting.length) {
      if (inboxDone) return undefined;
      await Promise.race([new Promise<void>((r) => (arrived = r)), aborted]);
    }
    return waiting.shift();
  }

  const end = (text: string): SDKResultMessage =>
    ({ ...base, uuid: randomUUID(), type: 'result', subtype: 'success', result: text, stop_reason: 'end_turn', total_cost_usd: costUsd, is_error: false, queued_turn_count: waiting.length, num_turns: 1, duration_ms: 0, duration_api_ms: 0, usage: {} as SDKResultMessage['usage'], modelUsage: {}, permission_denials: [] });

  async function* compact(): AsyncGenerator<SDKMessage> {
    const pre = tokens;
    tokens = 3_000;
    yield { ...base, uuid: randomUUID(), type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: pre, post_tokens: tokens } };
    yield end('');
  }

  async function* turn(script: string): AsyncGenerator<SDKMessage> {
    const texts: string[] = [];
    let pace = 0;
    let last = ''; // result of the last `tool` command
    let trailing = false;
    const sleep = (ms: number) => Promise.race([new Promise((r) => setTimeout(r, ms)), woken, aborted]);
    async function* say(text: string): AsyncGenerator<SDKMessage> {
      texts.push(text);
      if (options.includePartialMessages) {
        const stream = (event: SDKPartialAssistantMessage['event']): SDKPartialAssistantMessage => ({ ...base, uuid: randomUUID(), type: 'stream_event', event });
        yield stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '', citations: null } });
        for (const chunk of text.split(/(?=\s)/).filter(Boolean)) {
          yield stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunk } });
          if (pace) await sleep(pace);
        }
        yield stream({ type: 'content_block_stop', index: 0 });
      }
      yield assistant([{ type: 'text', text, citations: null }]);
    }
    yield { ...base, uuid: randomUUID(), type: 'system', subtype: 'init', cwd, model: reportedModel, tools: [], mcp_servers: [], permissionMode: options.permissionMode ?? 'default', apiKeySource: 'none', claude_code_version: 'fake', slash_commands: [], output_style: 'default', skills: [], plugins: [] };
    if (script.trim() === '/compact') return yield* compact();
    const seed = script.includes('[context reset]');
    const lines = seed ? ['echo'] : script.split('\n');
    if (seed && resetUsage) usageTokens = resetUsage;
    const save = script.includes('The server resets your context after this turn');
    if (saveDelay.ms && save) lines.unshift(`sleep ${saveDelay.ms}`, ...(saveDelay.fold ? ['fold'] : []));
    if (saveFail && save) lines.push(`fail ${saveFail}`);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (interrupted) await new Promise((r) => setTimeout(r, interruptDelay));
      if (interrupted) return interrupted = false, yield { ...base, uuid: randomUUID(), type: 'result', subtype: 'error_during_execution', errors: [], stop_reason: null, total_cost_usd: costUsd, is_error: true, num_turns: 1, duration_ms: 0, duration_api_ms: 0, usage: {} as SDKResultMessage['usage'], modelUsage: {}, permission_denials: [] };
      const [, cmd, rest = ''] = /^(\w+)\s*(.*)$/.exec(line.trim()) ?? [];
      const id = `toolu_fake_${++n}`;
      if (cmd === 'say') {
        yield* say(rest);
      } else if (cmd === 'echo') {
        yield* say(script);
      } else if (cmd === 'option') {
        yield* say(`${rest}=${JSON.stringify(options[rest as keyof typeof options])}`);
      } else if (cmd === 'fail') {
        lastUsage = tokens += 30_000;
        const subtype = rest as SDKResultError['subtype'];
        return yield { ...base, uuid: randomUUID(), type: 'result', subtype, errors: [`fake ${rest}`], stop_reason: null, total_cost_usd: 0, is_error: true, num_turns: 1, duration_ms: 0, duration_api_ms: 0, usage: {} as SDKResultMessage['usage'], modelUsage: {}, permission_denials: [] };
      } else if (cmd === 'apierror') {
        const [code, ...words] = rest.split(' ');
        const text = words.join(' ') || code;
        yield { ...assistant([{ type: 'text', text, citations: null } as Assistant['content'][number]]), error: code as SDKAssistantMessage['error'] };
        return yield { ...base, uuid: randomUUID(), type: 'result', subtype: 'success', result: text, stop_reason: null, total_cost_usd: costUsd, is_error: true, queued_turn_count: waiting.length, num_turns: 1, duration_ms: 0, duration_api_ms: 0, usage: {} as SDKResultMessage['usage'], modelUsage: {}, permission_denials: [] };
      } else if (cmd === 'apithrow') {
        yield { ...assistant([{ type: 'text', text: 'Invalid API key', citations: null } as Assistant['content'][number]]), error: rest as SDKAssistantMessage['error'] };
        throw new Error('Claude Code returned an error result: odd text');
      } else if (cmd === 'subapierror') {
        yield { ...assistant([{ type: 'text', text: 'sub-agent failed', citations: null } as Assistant['content'][number]]), parent_tool_use_id: 'toolu_sub', error: rest as SDKAssistantMessage['error'] };
      } else if (cmd === 'usage') {
        const [i, o = '0', c = '0'] = rest.split(/\s+/);
        usageTokens = Number(i); outputTokens = Number(o); cacheReadTokens = Number(c);
      } else if (cmd === 'trailing') {
        trailing = true;
      } else if (cmd === 'fold') {
        for (const w of waiting.splice(0)) lines.push(...(typeof w.message.content === 'string' ? w.message.content : '').split('\n'));
      } else if (cmd === 'later') {
        const [, ms, text = ''] = /^(\d+)\s+(.*)$/.exec(rest) ?? [];
        setTimeout(() => {
          const uuid = randomUUID();
          laterIds.add(uuid);
          waiting.push({ ...base, uuid, type: 'user', message: { role: 'user', content: text.replace(/\\n/g, '\n') } });
          arrived();
        }, Number(ms));
      } else if (cmd === 'savedelay') {
        const [ms, fold] = rest.split(/\s+/);
        saveDelay = { ms: Number(ms), fold: fold === 'fold' };
      } else if (cmd === 'savefail') {
        saveFail = rest === 'off' ? '' : rest;
      } else if (cmd === 'resetusage') {
        resetUsage = Number(rest);
      } else if (cmd === 'window') {
        windowSize = Number(rest);
      } else if (cmd === 'rmodel') {
        reportedModel = rest || process.env.JARVIS_FAKE_SDK_MODEL || 'claude-fake';
      } else if (cmd === 'cost') {
        costUsd = Number(rest);
        mkdirSync(dirname(totalFile), { recursive: true });
        writeFileSync(totalFile, String(costUsd));
      } else if (cmd === 'slowinterrupt') {
        interruptDelay = Number(rest);
      } else if (cmd === 'pace') {
        pace = Number(rest);
      } else if (cmd === 'tooldelay') {
        toolDelay = Number(rest);
      } else if (cmd === 'sleep') {
        await sleep(Number(rest));
      } else if (cmd === 'write') {
        const [, path, content = ''] = /^(\S+)\s?(.*)$/.exec(rest) ?? [];
        const file_path = resolve(cwd, path);
        yield assistant([{ type: 'tool_use', id, name: 'Write', input: { file_path, content } }]);
        const denied = await hookDenial('Write', { file_path, content }, id);
        if (denied !== undefined) { yield result(id, denied, true); yield* say(`deny ${denied}`); continue; }
        mkdirSync(dirname(file_path), { recursive: true });
        writeFileSync(file_path, content);
        if (toolDelay) await sleep(toolDelay);
        yield result(id, `File created successfully at: ${file_path}`);
      } else if (cmd === 'bash') {
        // The server snapshots notes when it sees the tool_use, so the command runs only after that message is consumed.
        yield assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: rest, description: 'fake' } }]);
        const denied = await hookDenial('Bash', { command: rest, description: 'fake' }, id);
        if (denied !== undefined) { yield result(id, denied, true); yield* say(`deny ${denied}`); continue; }
        // Async: the fake runs inside the server, and a blocking command would freeze it.
        const r = await promisify(exec)(rest, { cwd }).then((o) => ({ text: o.stdout, is_error: false }), (e: Error) => ({ text: e.message, is_error: true }));
        if (toolDelay) await sleep(toolDelay);
        yield result(id, r.text, r.is_error);
      } else if (cmd === 'bg') {
        const taskId = `bg-${++bgCount}`;
        yield assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: rest, description: 'fake', run_in_background: true } }]);
        const denied = await hookDenial('Bash', { command: rest, description: 'fake', run_in_background: true }, id);
        if (denied !== undefined) { yield result(id, denied, true); yield* say(`deny ${denied}`); continue; }
        bgOutput.set(taskId, `output of background task ${taskId}: ${rest}`);
        bgLive.add(taskId);
        yield bgLevel(); // the real SDK reports the live-task set before the turn goes on
        yield result(id, JSON.stringify({ backgroundTaskId: taskId })); // the real SDK returns at once with the task id
      } else if (cmd === 'bashoutput') {
        yield assistant([{ type: 'tool_use', id, name: 'BashOutput', input: { task_id: rest } }]);
        const denied = await hookDenial('BashOutput', { task_id: rest }, id);
        if (denied !== undefined) { yield result(id, denied, true); yield* say(`deny ${denied}`); continue; }
        last = bgOutput.get(rest) ?? `no background task ${rest}`;
        if (toolDelay) await sleep(toolDelay);
        yield result(id, last);
      } else if (cmd === 'bgwake') {
        const [, ms, text = ''] = /^(\d+)\s+(.*)$/.exec(rest) ?? [];
        bgWake = { ms: Number(ms), script: text, taskId: `bg-${bgCount}` };
      } else if (cmd === 'tool') {
        const [, name, json = '{}'] = /^(\S+)\s?(.*)$/.exec(rest) ?? [];
        const input = JSON.parse(json);
        yield assistant([{ type: 'tool_use', id, name, input }]);
        const denied = await hookDenial(name, input, id);
        if (denied !== undefined) { yield result(id, denied, true); yield* say(`deny ${denied}`); continue; }
        const r = await mcp(name, input).catch((e: Error) => ({ text: e.message, is_error: true }));
        last = r.text;
        if (toolDelay) await sleep(toolDelay);
        yield result(id, r.text, r.is_error);
      } else if (cmd === 'tools') {
        // tools <server>: the tools/list of an in-process MCP server, said as one JSON line, so a spec can pin
        // the freshness of a tool schema (the role enum of spawn_agent) without a restart.
        const out = await (await clientOf(rest.trim())).listTools({});
        last = JSON.stringify(out.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })));
        yield* say(last);
      } else if (cmd === 'result') {
        yield* say(last);
      } else if (cmd === 'perm') {
        const [, name, json = '{}'] = /^(\S+)\s?(.*)$/.exec(rest) ?? [];
        const input = JSON.parse(json);
        yield assistant([{ type: 'tool_use', id, name, input }]);
        const denied = await hookDenial(name, input, id); // the hooks fire before the permission pipeline in every mode
        if (denied !== undefined) { yield result(id, denied, true); yield* say(`deny ${denied}`); continue; }
        if (!options.canUseTool) throw new Error('fake sdk: perm needs options.canUseTool');
        const signal = options.abortController?.signal ?? new AbortController().signal;
        const r = await Promise.race([options.canUseTool(name, input, { signal, toolUseID: id, requestId: randomUUID() }), aborted]);
        if (r?.behavior === 'allow') {
          yield result(id, 'allowed');
          yield* say(`allow ${JSON.stringify(r.updatedInput ?? input)}`);
        } else {
          yield result(id, r?.message ?? 'no decision', true);
          yield* say(`deny ${r?.message}`);
        }
      }
    }
    if (!texts.length && defaultReplies.length) { // the turn's script (a pushed report, a plain user line) said nothing: the session's next queued reply answers with its usage
      const reply = defaultReplies.shift()!;
      [usageTokens, outputTokens, cacheReadTokens] = reply.usage;
      yield* say(reply.text);
    }
    lastUsage = tokens += 30_000;
    yield end(texts.join('\n'));
    if (trailing) yield { ...base, uuid: randomUUID(), type: 'system', subtype: 'session_state_changed', state: 'idle' };
  }

  async function* run(): AsyncGenerator<SDKMessage, void> {
    try {
      for (;;) {
        const next = await nextMessage();
        if (!next) return;
        const c = next.message.content;
        interrupted = false, inTurn = true, woken = new Promise<void>((res) => (wake = res));
        try {
          if (next.uuid && laterIds.has(next.uuid)) { // like the real SDK: a status message first, then the model's first output a while later
            yield { ...base, uuid: randomUUID(), type: 'system', subtype: 'status', status: 'requesting' };
            await new Promise((r) => setTimeout(r, 1500));
          }
          yield* turn(typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : '')).join('\n'));
          const w = bgWake; bgWake = null;
          if (w) { // the real SDK notifies when the task completes (<ms> after the turn's result), then the wake turn it causes follows
            await Promise.race([new Promise((r) => setTimeout(r, w.ms)), aborted]);
            yield { ...base, uuid: randomUUID(), type: 'system', subtype: 'task_notification', task_id: w.taskId, status: 'completed', output_file: '', summary: 'background command completed' };
            bgLive.delete(w.taskId);
            yield bgLevel(); // a finishing task leaves the live-task set after its notification
            const uuid = randomUUID();
            laterIds.add(uuid);
            waiting.push({ ...base, uuid, type: 'user', message: { role: 'user', content: w.script.replace(/\\n/g, '\n') } });
            arrived();
          }
        } finally { inTurn = false; }
      }
    } finally {
      try { fakeChild?.kill('SIGKILL'); } catch {} // the query closing ends the fake CLI, as the real SDK ends the real one
    }
  }

  // Only what the server calls; the cast stands in for the many other control methods of a real Query.
  const q: Pick<Query, 'getContextUsage' | 'interrupt' | 'setModel' | 'applyFlagSettings'> & AsyncGenerator<SDKMessage, void> = Object.assign(run(), {
    getContextUsage: async (o?: { detail?: 'summary' | 'full' }) => ({ totalTokens: o?.detail === 'full' ? tokens : lastUsage, maxTokens: windowSize }) as Awaited<ReturnType<Query['getContextUsage']>>,
    interrupt: async () => void (inTurn && ((interrupted = true), wake())),
    setModel: async () => {},
    applyFlagSettings: async () => {},
  });
  return q as Query;
};
