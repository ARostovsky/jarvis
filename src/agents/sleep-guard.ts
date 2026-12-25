// The anti-sleep guard of the live SDK gate (agents.ts): an agent that waits with a blind foreground
// sleep burns its turn on nothing, because the harness already re-invokes the session when a background command
// or sub-agent finishes. The guard rides a PreToolUse hook, which the SDK fires before the permission pipeline
// in every mode (auto mode included, sub-agents included); the same check stays in canUseTool as the second
// layer, for modes and binaries that skip the hook. A sleep inside a loop or condition, a shell-backgrounded
// sleep, a run_in_background call and any sleep at or under SLEEP_LIMIT_S pass; so does everything the parser
// cannot read.
// shortcut: plain text scan, no quoting grammar: a sleep inside quotes, $( ) or a subshell is missed; tighten only when an agent hits it
import type { HookCallbackMatcher } from '@anthropic-ai/claude-agent-sdk';

export const SLEEP_LIMIT_S = 30; // the longest blind foreground sleep an agent may run

const CONTROL = /\b(?:while|until|for|if|case|break|continue)\b/; // anything conditional in a sleep's own segment, or a watch fragment with an early exit; closers stay out: the construct tracker below owns them, and words like `echo done` are arguments, not loops
const OPEN: Record<string, string> = { while: 'done', until: 'done', for: 'done', if: 'fi', case: 'esac' }; // a construct opened by a segment closes at the matching word
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/; // env assignments may prefix the sleep
const DUR = /^(\d+(?:\.\d+)?)([smhd]?)$/;
const MULT: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, d: 86400 };

// The total seconds the command sleeps at the top level with no way out: every plain segment that opens with
// `sleep` sums its durations, judged on its own segment alone, so a blind sleep before an unrelated loop or
// condition still counts. 0 when no such segment exists, when a control word makes that segment's wait
// conditional, or when the sleep sits inside a construct the tracker still counts open (multiline included).
export function blindSleepS(cmd: string): number {
  const bare = cmd.replace(/(^|\s)#[^\n]*/g, '$1'); // words in a comment are not commands
  const parts = bare.split(/(&&|\|\||[;|&\n])/); // the separator after a segment says how it runs
  let total = 0;
  const closers: string[] = []; // the closers (done/fi/esac) of the constructs still open: every segment inside one is conditional
  for (let i = 0; i < parts.length; i += 2) {
    const toks = parts[i].split(/\s+/).filter((t) => t && !ASSIGN.test(t));
    const open = OPEN[toks[0]];
    if (closers.length) {
      if (open) closers.push(open); // a construct opened inside another closes first
      else if (toks[0] === closers[closers.length - 1]) closers.pop();
      continue;
    }
    if (open) { closers.push(open); continue; } // the construct's body follows in later segments
    if (CONTROL.test(parts[i])) continue; // a control word in the segment makes that segment's wait conditional
    if (toks[0] !== 'sleep' || parts[i + 1] === '&') continue; // `&` shell-backgrounds it: the turn goes on
    for (const t of toks.slice(1)) { const m = DUR.exec(t); if (m) total += Number(m[1]) * MULT[m[2]]; }
  }
  return total;
}

// The decision for any tool call: the deny text for a blind foreground sleep over SLEEP_LIMIT_S, else nothing.
export function sleepRefusal(toolName: string, input: unknown): string | undefined {
  if (toolName !== 'Bash') return;
  const { command, run_in_background } = (input ?? {}) as { command?: unknown; run_in_background?: unknown };
  if (typeof command !== 'string' || run_in_background) return; // a background run blocks nothing
  const totalS = blindSleepS(command);
  if (totalS <= SLEEP_LIMIT_S) return;
  return `That command sleeps ${totalS}s in the foreground with no way out: the harness re-invokes this session when a background command or sub-agent finishes, so end the turn instead of sleeping or polling. A genuinely long wait goes to Bash with run_in_background: true.`;
}

// The Options hook of the guard: in permissionMode 'auto' the SDK calls canUseTool only for the calls its classifier
// cannot decide, a blind sleep is classifiable-safe, so without this hook the guard never runs there.
export function sleepHooks(): HookCallbackMatcher[] {
  return [{
    matcher: 'Bash',
    hooks: [async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const deny = sleepRefusal(input.tool_name, input.tool_input);
      return deny ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: deny } } : {};
    }],
  }];
}
