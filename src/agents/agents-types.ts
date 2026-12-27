import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { createRequire } from 'node:module';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat as lstatP } from 'node:fs/promises';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { claudePathOverride, type Efforts } from './connections.ts';

// Tests only: JARVIS_FAKE_SDK names a module whose query() stands in for the SDK's (e2e/fake-sdk.ts), so e2e runs need no API.
export const query: typeof sdkQuery = process.env.JARVIS_FAKE_SDK ? (await import(resolve(process.env.JARVIS_FAKE_SDK))).query : sdkQuery;

export type Status = 'running' | 'idle' | 'waiting' | 'parked' | 'error' | 'stopped';

export type Agent = {
  id: string;
  name: string;
  task: string;
  cwd: string;
  status: Status;
  busyAt?: number; // when the agent's current working stretch began (the at of its last turn into running/waiting/parked); rides the snapshot, so the UI can lift a hand hide older than it
  lastText: string;
  costUsd: number;
  stepPrompt?: string; // pipeline step agent: the step's static system_prompt, appended to its system prompt
  sentPrompt?: string; // the composed system prompt as the agent's last session start actually sent it (the sent_prompt event restores it); the prompt row serves it, never a recomposition
  ctxTokens?: number; // size of the last top-level call (in memory only): a reusable pipeline agent is rotated out by it
  role?: string; // the squad role this agent was spawned under; unset for the arbiter and agents restored from an old log
  parentId?: string; // undefined only for the arbiter
  lead?: boolean; // the arbiter opted in: this agent has spawn_agent and may coordinate sub-agents
  model?: string; // alias (haiku | sonnet | opus) or a gateway model id; unset = model from settings
  effort?: Efforts; // unset = the default for its role
  connectionId?: string; // the connection its squad role names ('' = the built-in Anthropic login); unset (agents from before squads, the arbiter) = the workspace's own choice, else the squad arbiter's connection
  logist?: boolean; // made by spawnLogist: its id is a squad logist id. Registry entries come and go (a squad switch releases them); this marker stays
  runtimeModel?: string; // the model the SDK session actually reports, e.g. claude-opus-5-5[1m]
  repo?: string; // set when cwd is a git worktree of this repo
  base?: string; // commit the worktree was created from; the gate is skipped while nothing changed since. Unset (old logs, item worktrees): no skip
  branch?: string; // the branch of that worktree when it is not jarvis/<id> (an item worktree of a pipeline)
  sharedWorkdir?: boolean; // cwd belongs to a pipeline item and is used by that item's step agents one after another: stop, cleanup, delete and archive never remove or discard it
  sessionId?: string;
  connection?: string; // connectionKey the session id belongs to; '' or unset = Anthropic login
  context?: { tokens: number; max: number; window: number; cap: number; soft: number }; // context window use after the last turn: max what the session reported, window the model entry's contextWindow (else max), cap the reset's hard bound, soft its soft bound (header colors)
  memoryTask?: string; // the task memory slug this agent was spawned with; sub-agents inherit it; persists through the spawned event
  squadSeen?: string; // in memory only: JSON of the workspace's squad at this agent's last message; a squads.json edit is told on the next one
};

// One tab in the UI: its own arbiter, agents, board and event log.
// memberOverrides: the per-workspace word over the disabled flag of one squad member (a role or logist), 'on' or 'off' by member id; an absent id follows the squad's flag.
// ceilingOverrideUsd: the per-workspace word over the squad's cost ceiling, set until removed; while set it is the ceiling the warning and the refusal enforce.
export type WorkspaceMeta = { id: string; name: string; project?: string; notes?: string; runnerSources?: string[]; metricCollectors?: string[]; connectionId?: string; squadId?: string; memberOverrides?: Record<string, 'on' | 'off'>; ceilingOverrideUsd?: number }; // runnerSources / metricCollectors: the ones enabled here, unset = all approved; squadId: unset = the default squad
// The user's reply to AskUserQuestion, merged into its input.
export type AskReply = { answers?: Record<string, string>; annotations?: Record<string, { preview?: string; notes?: string }> };

export const ARBITER = 'arbiter';
// The Jarvis effort vocabulary; a connection may map each of these to the word its gateway knows (effortMap).
export const EFFORTS = ['low', 'medium', 'high'] as const;
export const ARBITER_MODEL = 'sonnet'; // the model of a squad without an arbiter block; a workspace's own model still wins
// Claude Code binary for sessions. The SDK bundles one pinned by npm (it never updates itself), so prefer the `claude` on PATH, which the native installer keeps current.
// The claudePath of connections.json overrides it ('bundled' = the SDK's own). Without an override the PATH one is used only if it is executable and not older than the bundled build; otherwise the bundled one runs.
// Resolved per session start, so an update applies to the next session. Logged once per change.
const sdkPackage = () => join(dirname(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk')), 'package.json');
const bundledVersion = (): string => { try { return readJson(sdkPackage()).claudeCodeVersion ?? '0'; } catch { return '0'; } };
const versionOlder = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split('.').map((n) => parseInt(n) || 0));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};
const claudeVersions = new Map<string, string | undefined>(); // realpath of a binary -> its version (undefined: the call failed)
let claudeLogged: string | undefined;
export function claudeBinary(): string | undefined {
  const choose = (path: string | undefined, why: string) => {
    const note = `claude: ${path ? `using ${path}` : 'using the SDK bundled build'} (${why})`;
    if (note !== claudeLogged) console.log((claudeLogged = note));
    return path;
  };
  const o = claudePathOverride();
  if (process.env.JARVIS_FAKE_SDK) return undefined;
  if (o === 'bundled') return choose(undefined, 'claudePath=bundled');
  if (o) return choose(resolve(o), 'claudePath');
  for (const d of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(d)) continue;
    const f = join(d, 'claude');
    try { if (!statSync(f).isFile()) continue; accessSync(f, constants.X_OK); } catch { continue; }
    const real = realpathSync(f);
    if (!claudeVersions.has(real)) {
      try { claudeVersions.set(real, /\d+\.\d+\.\d+/.exec(execFileSync(f, ['--version'], { encoding: 'utf8', timeout: 5000, stdio: 'pipe' }))?.[0]); } catch { claudeVersions.set(real, undefined); }
    }
    const v = claudeVersions.get(real);
    if (!v) return choose(undefined, `${f} --version failed`);
    if (versionOlder(v, bundledVersion())) return choose(undefined, `${f} is ${v}, older than the bundled ${bundledVersion()}`);
    return choose(f, `version ${v}`);
  }
  return choose(undefined, 'no executable claude on PATH');
}

export const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

export const execFileP = promisify(execFile);
export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' });
// Async twin of git() for the archive path: the event loop stays free while git runs.
export const gitA = async (cwd: string, ...args: string[]) => (await execFileP('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })).stdout;

// The config root of the Claude CLI itself: CLAUDE_CONFIG_DIR wins, like the sessions' own CLI resolves it.
// Plugins, user skills and settings all live under it, so jarvis and the sessions read the same root.
export const claudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

// Only what agents need from ~/.claude/settings.json: auth (apiKeyHelper, env such as a proxy URL), model and commit attribution.
// Loading full user settings drags in all plugins and hooks: ~5x the tokens per turn.
function userSettings() {
  try {
    const { apiKeyHelper, env, model, attribution, includeCoAuthoredBy } = readJson(join(claudeConfigDir(), 'settings.json'));
    return { apiKeyHelper, env, model, attribution, includeCoAuthoredBy };
  } catch {
    return {};
  }
}
export const SETTINGS = userSettings();
export const SETTINGS_MODEL: string | undefined = SETTINGS.model;

export const exists = (p: string) => lstatP(p).then(() => true, () => false);

// The SDK limits of a spawned agent from its squad limits: maxTurns exactly as given (the caller applies the plan 3.4
// defaults 1000/50 when the squad omits them), maxBudgetUsd as a backstop
// 50% over the squad limit (the SDK counts one session, the squad limit is about the agent's whole run). Without squad
// limits an agent runs without SDK limits.
export function sdkLimits(l?: { maxTurns?: number; maxBudgetUsd?: number }): { maxTurns?: number; maxBudgetUsd?: number } {
  if (!l) return {};
  return { ...(l.maxTurns !== undefined && { maxTurns: l.maxTurns }), ...(l.maxBudgetUsd !== undefined && { maxBudgetUsd: Math.round(l.maxBudgetUsd * 1.5) }) };
}
