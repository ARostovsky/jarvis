// Health of the user's LLM access: the outcome of real agent runs and of explicit probes, keyed by connection key. No status page and no automatic probe: the module never polls and never runs a probe on its own.
import { EventEmitter } from 'node:events';

export type Level = 'ok' | 'minor' | 'major' | 'unknown';
export type Local = { ok: boolean; kind?: Kind; at: number; latencyMs: number };
// outcomes: the per-connection map, keyed by connection key; level and local: the '' key (runs that did not name a connection), kept in the payload until the server wiring task picks keys per workspace.
export type Health = { level: Level; local?: Local; outcomes: Record<string, Local> };
export type Kind = 'auth' | 'network' | 'server' | 'rate' | 'slow';

const SLOW_MS = 30_000; // a model call whose first token takes longer than this is yellow
const PROBE_TIMEOUT_MS = 60_000;

export const health = new EventEmitter();
export let current: Health = { level: 'unknown', outcomes: {} };
const outcomes = new Map<string, Local>();
let probe: ((abort: AbortController) => Promise<void>) | undefined, probing = false;
export const setProbe = (f: (abort: AbortController) => Promise<void>) => { probe = f; };
export const resetOutcome = () => { outcomes.clear(); probing = false; }; // tests only

// Error type from the SDK's assistant-message error code, or from the text of an 'unknown' error and of exceptions ("API Error: 503 ...", "Connection error."). Anything else (bad prompt, billing, tool or agent failure, abort) is undefined: it says nothing about the API.
const CODE = '(?:status|API Error:?|HTTP)\\s*';
export function classify(err: string | undefined): Kind | undefined {
  if (!err) return undefined;
  if (new RegExp(`^(authentication_failed|oauth_org_not_allowed|account_on_hold|verification_required|cloud_credential_error)$|${CODE}(401|403)\\b|Invalid API key|Fix external API key`, 'i').test(err)) return 'auth';
  if (new RegExp(`^(server_error|overloaded)$|${CODE}5\\d\\d\\b|overloaded_error`, 'i').test(err)) return 'server';
  if (new RegExp(`^rate_limit$|${CODE}429\\b`, 'i').test(err)) return 'rate';
  if (/\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b|fetch failed|Connection error|Request timed out|socket hang up/i.test(err)) return 'network';
  return undefined;
}

// Level of one outcome: success ok, slow or rate limited minor, auth, network and server errors major.
export const localLevel = (l: Local): Level => (l.ok ? 'ok' : l.kind === 'rate' || l.kind === 'slow' ? 'minor' : 'major');
// Verdict for one connection: gray (unknown) while nothing ran through it, then green, yellow or red.
export const verdict = (l: Local | undefined): Level => (l ? localLevel(l) : 'unknown');

function publish() {
  const local = outcomes.get('');
  current = { level: verdict(local), local, outcomes: Object.fromEntries(outcomes) };
  health.emit('change', current);
}

// Called when a real agent turn or an explicit probe ends. key: the connection the run went through; a call that does not name one lands on ''. err: the SDK's error code or message, undefined on success. Unrelated errors are ignored.
export function recordOutcome(err: string | undefined, latencyMs: number, at = Date.now(), key = '') {
  const prev = outcomes.get(key);
  if (prev && at < prev.at) return; // a probe that started before a newer outcome of the same key must not overwrite it
  const kind = err === undefined ? (latencyMs > SLOW_MS ? 'slow' : undefined) : classify(err);
  if (err !== undefined && !kind) return;
  outcomes.set(key, { ok: err === undefined && kind !== 'slow', kind, at, latencyMs });
  publish();
}

// Runs the registered probe once, capped by timeoutMs (its expiry records a network failure). Nothing here calls it: the caller decides when a probe is wanted.
export async function runProbe(timeoutMs = PROBE_TIMEOUT_MS) {
  if (!probe || probing) return;
  probing = true;
  const at = Date.now();
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([probe(abort), new Promise<never>((_, no) => { timer = setTimeout(() => (abort.abort(), no(new Error('ETIMEDOUT: probe timed out'))), timeoutMs); })]);
  } catch (e) { recordOutcome((e as Error).message, 0, at); } finally { clearTimeout(timer); probing = false; }
}
