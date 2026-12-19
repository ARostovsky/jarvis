import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sdkLimits } from '../../src/agents/agents-types.ts';

test('squad limits become the SDK limits: turns as set, budget as a +50% backstop', () => {
  assert.deepEqual(sdkLimits({ maxTurns: 40, maxBudgetUsd: 20 }), { maxTurns: 40, maxBudgetUsd: 30 });
  assert.deepEqual(sdkLimits({ maxTurns: 40 }), { maxTurns: 40 });
  assert.deepEqual(sdkLimits({ maxBudgetUsd: 3.4 }), { maxBudgetUsd: 5 }); // rounded, never above the backstop by a fraction
  assert.deepEqual(sdkLimits({}), {});
});

test('no squad limits means an agent runs without SDK limits', () => {
  assert.deepEqual(sdkLimits(undefined), {});
});
