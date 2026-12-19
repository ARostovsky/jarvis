// Test squads file (squads.json): the squad store of a server under test, written into its throwaway data dir.
// Low values where a spec would otherwise wait (the reset save turn, the logist idle TTL); login roles only, so
// the file stays valid with or without a connections.json. Plain node, no Playwright import: test/setup-env.ts uses it too.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Over = { squads?: object[]; [k: string]: unknown };

// One squad with the canonical role ids; `over` replaces or adds any field (roles included).
export const testSquad = (over: Over = {}) => ({
  id: 'default', name: 'Default',
  reset: { saveTimeoutMs: 1000 },
  roles: [
    { id: 'searcher', description: 'mechanical lookups', model: 'haiku', effort: 'low', base: 'searcher' },
    { id: 'coder', description: 'writes code', model: 'sonnet', effort: 'medium', base: 'coder' },
    { id: 'reviewer', description: 'reviews code', model: 'opus', effort: 'high', base: 'reviewer' },
  ],
  ...over,
});

// The whole file. Without `squads` it holds the one default squad; pass `squads` to replace the list.
export const testSquadsConfig = (over: Over = {}) => {
  const { squads, ...rest } = over;
  return { version: 1, defaultSquadId: 'default', logistIdleTtlMinutes: 1, ...rest, squads: squads ?? [testSquad()] };
};

// Writes <dataHome>/jarvis/squads.json (dataHome = the XDG_DATA_HOME of the server under test). The store re-reads
// the file at every call, so a spec may write it while the server runs.
export function writeSquadsFile(dataHome: string, over: Over = {}) {
  const dir = join(dataHome, 'jarvis');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'squads.json'), JSON.stringify(testSquadsConfig(over), null, 2));
}
