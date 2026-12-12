// Test helper: runs `fn` with JARVIS_FORMATS_FILE pointing at a throwaway table (see src/formats.ts).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function withFormats<T>(table: object, fn: () => T): T {
  const f = join(mkdtempSync(join(tmpdir(), 'jarvis-fmt-')), 'formats.json'), was = process.env.JARVIS_FORMATS_FILE;
  writeFileSync(f, JSON.stringify(table));
  process.env.JARVIS_FORMATS_FILE = f;
  try { return fn(); } finally { if (was === undefined) delete process.env.JARVIS_FORMATS_FILE; else process.env.JARVIS_FORMATS_FILE = was; }
}
// Spec format at version 2 (supported 1 and 2); manifest format likewise.
export const V2 = { current: 2, supported: [1, 2], changes: { 2: { summary: 'step prompts moved to a prompt file', migrate: ['move each prompt into steps.<step>.prompt_file', 'set the version to 2'] } } };
export const TABLE2 = { spec: V2, manifest: V2 };
export async function withFormatsAsync<T>(table: object, fn: () => Promise<T>): Promise<T> {
  const f = join(mkdtempSync(join(tmpdir(), 'jarvis-fmt-')), 'formats.json'), was = process.env.JARVIS_FORMATS_FILE;
  writeFileSync(f, JSON.stringify(table));
  process.env.JARVIS_FORMATS_FILE = f;
  try { return await fn(); } finally { if (was === undefined) delete process.env.JARVIS_FORMATS_FILE; else process.env.JARVIS_FORMATS_FILE = was; }
}
