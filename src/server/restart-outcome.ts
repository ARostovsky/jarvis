// The outcome wait of `jarvis restart` (bin/jarvis.mjs): the server's soft restart answers the POST at once
// and finishes on its own (a drain bounded by JARVIS_RESTART_GRACE_S, then a 10 s handoff window in which a
// child process takes over the inherited socket; softRestart in server.ts). /api/boot answers 503 the whole
// time a restart is under way and 200 with the serving pid afterwards: a new pid means the handoff succeeded,
// the old pid means the server aborted the restart and kept serving, so the CLI can report the real outcome
// instead of exiting right after the POST.
export type BootProbe = () => Promise<number>; // a 200 answers the pid; any other HTTP answer is -1; no answer at all is 0
export type RestartOutcome = { pid: number } | 'aborted' | 'cancelled';

// before: the pid the restart POST went to. cancelled: polled between rounds for a Ctrl-C. The timeout
// reaching zero reports the same abort as an explicit old-pid answer: the new server never came up.
export async function waitRestart(before: number, boot: BootProbe, timeoutMs: number, cancelled?: () => boolean, pollMs = 250): Promise<RestartOutcome> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await new Promise((r) => setTimeout(r, pollMs));
    if (cancelled?.()) return 'cancelled';
    const pid = await boot();
    if (pid > 0 && pid !== before) return { pid };
    if (pid === before) return 'aborted';
    if (Date.now() >= deadline) return 'aborted';
  }
}
