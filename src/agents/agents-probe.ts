import { tmpdir } from 'node:os';
import { classify, recordOutcome, setProbe } from '../server/health.ts';
import { connectionKey, resolveConnection, withConnection, loginCatalog, loginEffortMap } from './connections.ts';
import { resolveSquad } from './squads.ts';
import { effortFor } from './agents-roles.ts';
import { query, SETTINGS, claudeBinary } from './agents-types.ts';
import { probeMemorySettings } from './agents-memory.ts';

// The registry title of every probe below: no workspace or agent exists at these call sites, so the scope part is
// 'server' and the name says which probe it is. crossSessionInbound 'refuse' closes them to harness peers, like
// every other jarvis session.
const probeTitle = (name: string) => `jarvis server/probe ${name}`;
const PROBE_SETTINGS = { ...SETTINGS, crossSessionInbound: 'refuse' as const, ...probeMemorySettings() }; // probes never keep memory

// One cheap turn for a caller that treats the answer as untrusted text: no tools, no session, no settings files, 30 s at most.
// With a workspace's squadId the squad of that workspace answers through its searcher role (else its first role);
// without a squad or without roles it is the first model of the login catalog (haiku when the record is absent).
export async function askQuick(system: string, prompt: string, squadId?: string): Promise<string> {
  const squad = resolveSquad(squadId);
  const role = squad && (squad.roles.find((r) => r.base === 'searcher') ?? squad.roles[0]);
  const conn = role ? resolveConnection(role.connection) : undefined;
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), 30_000);
  try {
    let out = '';
    for await (const m of query({ prompt, options: { model: role?.model ?? loginCatalog()[0]?.id ?? 'haiku', effort: effortFor(conn, role?.effort, conn ? undefined : loginEffortMap()), systemPrompt: system, maxTurns: 1, tools: [], skills: [], persistSession: false, settingSources: [], title: probeTitle('ask'), ...withConnection(process.env, PROBE_SETTINGS, conn), pathToClaudeCodeExecutable: claudeBinary(), cwd: tmpdir(), abortController } })) {
      if (m.type === 'result' && m.subtype === 'success') out = m.result;
    }
    return out;
  } finally { clearTimeout(timer); }
}

// The health dot's explicit click probe (plan 3.9): one maxTurns-1, no-tools call through the connection of the
// given squad's searcher role (else its first role; no squad or no roles = the Anthropic login). The outcome lands
// like a real run, on the key of the connection the call went through, so the dot colors and the SSE map updates.
export async function probeSquad(squadId?: string): Promise<{ ok: boolean; answer?: string; error?: string }> {
  const squad = resolveSquad(squadId);
  const role = squad && (squad.roles.find((r) => r.base === 'searcher') ?? squad.roles[0]);
  const conn = role ? resolveConnection(role.connection) : undefined;
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), 30_000);
  const t = Date.now();
  let err: string | undefined;
  let out = '';
  try {
    for await (const m of query({ prompt: 'Reply with: ok', options: { model: role?.model ?? loginCatalog()[0]?.id ?? 'haiku', effort: effortFor(conn, role?.effort, conn ? undefined : loginEffortMap()), systemPrompt: 'You are a connection status probe. Reply with the word ok and nothing else.', maxTurns: 1, tools: [], skills: [], persistSession: false, settingSources: [], title: probeTitle(`squad${squadId ? ` ${squadId}` : ''}`), ...withConnection(process.env, PROBE_SETTINGS, conn), pathToClaudeCodeExecutable: claudeBinary(), cwd: tmpdir(), abortController } })) {
      if (m.type === 'assistant' && m.error) err = m.error === 'unknown' ? m.message.content.map((b) => (b.type === 'text' ? b.text : '')).join(' ') : m.error;
      if (m.type === 'result') {
        if (m.subtype === 'success' && !m.is_error) out = m.result;
        else if (!err) err = m.subtype === 'success' ? m.result : m.subtype;
      }
    }
  } catch (e) {
    // The SDK yields the typed error (authentication_failed) first, then throws a text classify() may not know: a recognized typed one wins.
    if (!classify(err)) err = (e as Error).message;
  } finally { clearTimeout(timer); }
  if (abortController.signal.aborted && !err) err = 'ETIMEDOUT: probe timed out'; // a timeout must not read as success
  recordOutcome(err, Date.now() - t, t, connectionKey(conn));
  return { ok: err === undefined, ...(out ? { answer: out } : {}), ...(err ? { error: err } : {}) };
}

// The health dot's fallback: one cheap call on the login's first catalog model (haiku when the record is
// absent), no tools, when no real run has finished lately and a browser watches.
setProbe(async (abortController) => {
  const t = Date.now();
  let err: string | undefined;
  const q = query({ prompt: 'Reply with: ok', options: { model: loginCatalog()[0]?.id ?? 'haiku', maxTurns: 1, tools: [], skills: [], persistSession: false, settingSources: [], title: probeTitle('health'), ...withConnection(process.env, PROBE_SETTINGS, resolveConnection()), pathToClaudeCodeExecutable: claudeBinary(), cwd: tmpdir(), abortController } });
  try {
    for await (const m of q) if (m.type === 'assistant' && m.error) err = m.error === 'unknown' ? m.message.content.map((b) => (b.type === 'text' ? b.text : '')).join(' ') : m.error;
  } catch (e) {
    // The CLI yields the typed error (authentication_failed) first, then throws a text that classify() may not know: a recognized typed one wins.
    if (!classify(err)) throw e;
  }
  if (abortController.signal.aborted) return; // timed out: the caller records that, a clean SDK end must not read as success
  recordOutcome(err, Date.now() - t, t);
});
