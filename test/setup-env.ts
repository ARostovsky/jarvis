// Preloaded by `npm test` (node --import): a JARVIS_* flag in the caller's shell must not change a test result.
// Every JARVIS_* variable is dropped, then the few defaults all tests rely on are set. A test that needs another value sets it itself.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const k of Object.keys(process.env)) if (k.startsWith('JARVIS_')) delete process.env[k];
Object.assign(process.env, {
  JARVIS_VOICE: '0', // voice stays off unless a test turns it on
  JARVIS_VOICE_MUTE_OUTPUT: '0',
  JARVIS_TMPGUARD: '0', // test servers never sweep the real /tmp
  JARVIS_ENV_FILE: '/dev/null', // never read the real local env file
  JARVIS_STATUS_URL: 'http://127.0.0.1:1/', // nothing listens on port 1: the status poll fails fast
  JARVIS_JOB_SOURCES_DIR: process.env.TMPDIR ? join(process.env.TMPDIR, 'job-sources') : mkdtempSync(join(tmpdir(), 'jarvis-job-sources-')), // npm test creates the first under its TMPDIR root; a file run directly gets a throwaway dir
});
