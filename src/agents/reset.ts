// Automatic arbiter context reset: when to act and what the fresh session is told. Pure, so the logic is unit-tested without a session.
import { CLOSE_EVIDENCE, openItemsSeed } from '../notes/openitems-wiring.ts';

// A configured bound lowered to 60% of the model window once that is known; the plain bound until then. 0 stays 0 (off).
export const resetLimit = (bound: number, max?: number) => (bound > 0 ? (max ? Math.min(bound, 0.6 * max) : bound) : 0);

// What a connection model entry knows about the window and the reset percents.
export type ResetModelEntry = { contextWindow?: number; reset?: { softPercent?: number; hardPercent?: number } } | undefined;

// The arbiter's reset bounds: percents of the context window of its model entry, else of the window its session
// reported; without any window the fixed defaults. A percent of 0 switches that bound off (resetLimit keeps the 0).
export function resetBounds(entry: ResetModelEntry, sessionMax?: number): { soft: number; hard: number } {
  const w = entry?.contextWindow ?? sessionMax;
  if (!w) return { soft: 150_000, hard: 200_000 };
  return { soft: Math.round((w * (entry?.reset?.softPercent ?? 50)) / 100), hard: Math.round((w * (entry?.reset?.hardPercent ?? 75)) / 100) };
}

// The fixed fallback of the soft context alert: without a connection or model entry there is no window to derive a bound from.
export const ALERT_FALLBACK_TOKENS = 200_000;

// The soft context alert bound of a non-arbiter agent: the soft bound of its model entry (the same lookup and
// session-max cap the arbiter's reset uses), so it never fires above what the session can hold; without an entry,
// or with the soft bound switched off (a soft percent of 0), the fixed fallback: the alert stays cost protection.
export const alertThreshold = (entry: ResetModelEntry, sessionMax?: number): number =>
  resetLimit(entry ? resetBounds(entry, sessionMax).soft : 0, sessionMax) || ALERT_FALLBACK_TOKENS;

// The context figures the header shows: the window of the model entry (else the one the session reported), and
// the soft and hard bounds the reset uses, the same lookup and session-max cap. A hard bound switched off (a hard
// percent of 0) shows the window as the cap: nothing to warn about before it.
export function contextFigure(entry: ResetModelEntry, sessionMax?: number): { window: number; soft: number; cap: number } {
  const b = resetBounds(entry, sessionMax);
  const window = entry?.contextWindow ?? sessionMax ?? 0;
  return { window, soft: resetLimit(b.soft, sessionMax), cap: resetLimit(b.hard, sessionMax) || window };
}

export type ResetPhase = 'none' | 'saving';

// Called at a successful arbiter result with no message left in the session's queue. Above `hard` it acts at once; above `soft` only
// when `calm` (no agent of the workspace runs or waits and the SDK queue is empty); neither the queue nor a count of ours can block it. hard 0 disables everything, soft 0 only the soft bound. `saving` is the
// once-only flag of a session; `force` (the RESET button) counts as over the hard bound, whatever the size or the bounds: the save-state turn is asked for once, and its result resets.
export function atResult(phase: ResetPhase, ctx: number, bounds: { soft: number; hard: number }, calm: boolean, hasNotes: boolean, force = false): { phase: ResetPhase; act?: 'ask' | 'reset' } {
  if (phase === 'saving') return { phase, act: 'reset' };
  const over = force || (bounds.hard > 0 && (ctx > bounds.hard || (bounds.soft > 0 && ctx > bounds.soft && calm)));
  return over ? { phase: 'saving', act: hasNotes ? 'ask' : 'reset' } : { phase };
}

// The boot note for agents cut mid-turn by a restart that no pipeline restart note covers (pipelines.restartNotes
// already tells the arbiter of those): from such an agent no report ever comes, so the arbiter must hear of it once,
// as one note, or it waits for a report forever. The arbiter itself is left out (its own cut turn simply continues
// with the next message), and so are logists (their next send respawns a fresh session by design, nothing to resume).
export function restartCutNote(cut: Iterable<string>, covered: ReadonlySet<string>, logist: (id: string) => boolean): string | undefined {
  const ids = [...cut].filter((id) => id !== 'arbiter' && !covered.has(id) && !logist(id));
  if (!ids.length) return undefined;
  return `[restart] Agents ${ids.join(', ')} were interrupted by the server restart: no report will come from them on its own. Resume each with send_to_agent if its work matters, or stop it with stop_agent if it does not.`;
}

export type SeedFacts = {
  workspace: string;
  project?: string;
  notes?: string;
  wsNotes?: string; // this workspace's own folder under notes
  agents: { id: string; name: string; status: string; repo?: string; branch: string; lastText: string }[]; // branch: branchOf, never recomputed from the bare id (a logist's branch ends in a hash)
  openItems?: string[]; // texts of the open and parked items of the panel (only with notes)
  pipelines?: string[]; // one line per pipeline that still works
  last: string; // the arbiter's last assistant text
  unhandled: string[]; // sent to the old session, no result for them yet: the SDK may not have handled them
  handled: { text: string; reply: string }[]; // sent while it was asked to save, answered by the old session
};

const SEED_CAP = 16_000;
const AGENTS_CAP = 4500;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function resetSeed(f: SeedFacts): string {
  const out = [
    `[context reset] Your context grew too large, so the server ended your session and started this new one in the same workspace "${f.workspace}". This is a context reset, not a new workspace: continue the work, and do not tell the user to start a new workspace. Workspace, tab, board, agents (running ones too) and the event log are unchanged; agent reports still reach you.`,
  ];
  if (f.project) out.push(`Project: ${f.project}`);
  if (f.notes) out.push(f.wsNotes
    ? `Notes folder: ${f.notes}. Your own files: ${f.wsNotes}/status.md, ${f.wsNotes}/open-items.md and your journal. Read README.md, CLAUDE.md and those first to recover the state. Other workspaces' state: ${f.notes}/workspaces/.`
    : `Notes folder: ${f.notes}. Read README.md, CLAUDE.md, status.md and your journal there first to recover the state.`);
  const oi = f.notes ? openItemsSeed(f.openItems ?? []) : '';
  if (oi) out.push(oi);
  if (f.pipelines?.length) out.push(f.pipelines.join('\n'));
  // The agent list gets its own budget, so many agents cannot push the last text and late messages out of the cap.
  const lines: string[] = [];
  let size = 0;
  for (const a of f.agents) {
    const line = `- ${a.id} (${a.name}): ${a.status}${a.repo ? `, repo ${a.repo}, branch ${a.branch}` : ''}${a.lastText ? `; last: ${clip(a.lastText.replace(/\s+/g, ' '), 300)}` : ''}`;
    if ((size += line.length) > AGENTS_CAP) break;
    lines.push(line);
  }
  out.push(f.agents.length ? `Agents:\n${lines.join('\n')}${f.agents.length > lines.length ? `\n… and ${f.agents.length - lines.length} more (list_agents)` : ''}` : 'Agents: none yet.');
  if (f.last) out.push(`Your last message before the reset (may be stale: do not repeat its open items or "on you" lists without re-verifying them):\n${clip(f.last, 1500)}${f.wsNotes ? `\nTreat every '- [ ]' item as not verified: keep its '[ ]' state. Do not sweep all items or spawn check agents for all of them; a check delegated to an agent for one item you act on is fine. ${CLOSE_EVIDENCE} Write it as '- [x] <text> verified <date>: <check>'. Never drop an item you did not verify, unless the user says it is done. Do not re-check a verified fact that cannot change. Open items are '- [ ]' lines, parked ones '- [~]' lines, done and verified ones '- [x] ... verified <DD-MM-YYYY>' lines of ${f.wsNotes}/open-items.md.` : ''}`);
  if (f.handled.length) out.push(`Already handled by your old session after it was asked to save, with its final reply; do not redo them, they may be missing from the notes:\n${f.handled.slice(-8).map((h) => `${clip(h.text, 400)}\n=> ${clip(h.reply, 300)}`).join('\n---\n')}`);
  if (f.unhandled.length) out.push(`Sent to your old session but possibly not handled yet; handle them now:\n${f.unhandled.slice(-8).map((t) => clip(t, 600)).join('\n---\n')}`);
  return clip(out.join('\n\n'), SEED_CAP);
}
