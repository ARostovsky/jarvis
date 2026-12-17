// Manifest rules shared by runner sources and metric collectors: the name pattern and the config limits. Pure, no imports from the registry.
import { getRunnersConfig } from './runners-config.ts';

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
// The bounds of the runners config (limits in runners.json); the tests write low ones.
export const limits = () => getRunnersConfig().limits;
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
