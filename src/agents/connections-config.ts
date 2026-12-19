// Boot validation of connections.json ($XDG_CONFIG_HOME/jarvis/connections.json): load, validate, init.
// A missing file is fine (only the built-in Anthropic login runs); a present but unparseable or must-have-invalid
// file stops the boot. The server calls `initConnectionsConfig` before it listens and exits 1 on a non-empty `fatal`.
// Messages come from the shared builder (src/runners/runner-schema.ts validateAgainst), the runners.json pattern.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fieldMessage, validateAgainst, type Problem } from '../runners/runner-schema.ts';

export const CONNECTIONS_FILE = 'connections.json';
// The same path src/agents/connections.ts has: secrets belong to config, not data. Read at call time so a test can set XDG_CONFIG_HOME first.
export const connectionsConfigFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'jarvis', CONNECTIONS_FILE);

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const show = (v: unknown) => { const t = JSON.stringify(v) ?? 'undefined'; return t.length > 60 ? `${t.slice(0, 57)}...` : t; };

// All problems of a parsed connections.json: the schema faults plus the cross-field rule of the model `reset` block
// (stored connections and the login record alike). `mustHave` marks what stops the boot; every other fault is one
// warning line. Pure, no file access.
export function connectionsProblems(raw: unknown): Problem[] {
  const problems = validateAgainst('connections', raw, CONNECTIONS_FILE);
  const cross: Problem[] = [];
  const resetProblems = (models: any, path: (string | number)[]) => {
    if (!Array.isArray(models)) return;
    models.forEach((m, mi) => {
      if (!isObj(m) || !isObj(m.reset)) return;
      const { softPercent, hardPercent } = m.reset;
      if (Number.isInteger(softPercent) && Number.isInteger(hardPercent) && softPercent >= hardPercent) {
        cross.push({
          path: [...path, mi, 'reset'], mustHave: true,
          message: fieldMessage('connections', CONNECTIONS_FILE, [...path, mi, 'reset'], `has softPercent ${show(softPercent)} and hardPercent ${show(hardPercent)}`, 'a soft percent lower than the hard percent'),
        });
      }
    });
  };
  const conns = isObj(raw) && Array.isArray(raw.connections) ? raw.connections : [];
  conns.forEach((c, ci) => { if (isObj(c)) resetProblems(c.models, ['connections', ci, 'models']); });
  if (isObj(raw) && isObj((raw as any).login)) resetProblems((raw as any).login.models, ['login', 'models']);
  return [...problems, ...cross];
}

export type ConnectionsBoot = { fatal: string[]; warnings: string[] };

// Reads the file. A missing file is fine; anything else broken comes back as `fatal` (must-have: the server must not
// start) or `warnings` (optional faults). Never exits and never logs: the caller prints and decides.
export function readConnectionsConfig(file = connectionsConfigFile()): ConnectionsBoot {
  if (!existsSync(file)) return { fatal: [], warnings: [] };
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    return { fatal: [`${CONNECTIONS_FILE}: ${file} is not valid JSON (${(e as Error).message}). Fix the file or delete it to use only the Anthropic login. Jarvis does not start.`], warnings: [] };
  }
  const problems = connectionsProblems(raw);
  // Every boot fatal ends the same way; the schema builder appends the suffix already, the cross rule does not.
  const fatal = (p: Problem) => (p.message.endsWith('Jarvis does not start.') ? p.message : `${p.message} Jarvis does not start.`);
  return { fatal: problems.filter((p) => p.mustHave).map(fatal), warnings: problems.filter((p) => !p.mustHave).map((p) => p.message) };
}

// The boot init: the must-have problems that stop the boot, plus the warnings to print. Call before the server listens.
export function initConnectionsConfig(): ConnectionsBoot {
  return readConnectionsConfig();
}
