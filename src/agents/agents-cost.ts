// Cost accounting and the graceful session budget stop (plan 3.7, decision 16). Leaf module: it imports only
// leaves, never agents.ts; the pump wires these into its result handling.
import type { ModelEntry } from './connections.ts';

export type Pricing = NonNullable<ModelEntry['pricing']>;
export type UsageCounts = { input: number; output: number; cacheRead: number };

// One turn's USD from the SDK usage counts and the model entry's pricing. Cache reads are counted at
// cacheReadUsdPerMtok, which defaults to 10 percent of inputUsdPerMtok (plan 3.7); cache writes are not priced.
export function turnCost(pricing: Pricing, u: UsageCounts): number {
  const cache = pricing.cacheReadUsdPerMtok ?? (pricing.inputUsdPerMtok ?? 0) * 0.1;
  return (u.input * (pricing.inputUsdPerMtok ?? 0) + u.output * (pricing.outputUsdPerMtok ?? 0) + u.cacheRead * cache) / 1e6;
}

// True when the pricing block carries any nonzero rate: such a model accrues real cost. An absent block or
// one with all rates 0 prices every turn at $0 (turnCost), the same test the cost accounting applies.
export const priced = (p?: Pricing): boolean =>
  (p?.inputUsdPerMtok ?? 0) > 0 || (p?.outputUsdPerMtok ?? 0) > 0 || (p?.cacheReadUsdPerMtok ?? 0) > 0;

// The pump's action at a turn boundary (decision 16): the one wrap-up notice at 80 percent, the one wrap-up
// turn at 100 percent, the stop after that turn. An unpriced model spends $0, so it never leaves 'none'.
export function budgetStep(spent: number, budget: number, noticed: boolean, wrapGranted: boolean): 'none' | 'notice' | 'wrapup' | 'stop' {
  if (wrapGranted) return 'stop';
  if (spent >= budget) return 'wrapup';
  if (!noticed && spent >= budget * 0.8) return 'notice';
  return 'none';
}
