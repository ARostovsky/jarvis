import { renameSync } from 'node:fs';

// Keeps two old runs: server.log -> .1 -> .2 (old .2 is overwritten). Rename, not copy: a process still holding the old handle keeps writing to the renamed file.
// Never throws: a missing file is normal, any other error only warns.
export function rotateLog(log: string, warn: (s: string) => void = console.error): void {
  for (const [from, to] of [[`${log}.1`, `${log}.2`], [log, `${log}.1`]]) {
    try { renameSync(from, to); } catch (e: any) { if (e?.code !== 'ENOENT') warn(`jarvis: could not rotate ${from}: ${e?.message ?? e}`); }
  }
}
