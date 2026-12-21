import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertThreshold, atResult, contextFigure, resetBounds, resetLimit, restartCutNote, resetSeed } from '../../src/agents/reset.ts';

test('bounds: percents of the model entry window, defaults 50 and 75', () => {
  assert.deepEqual(resetBounds({ contextWindow: 200_000 }, undefined), { soft: 100_000, hard: 150_000 });
  assert.deepEqual(resetBounds({ contextWindow: 100_000, reset: { hardPercent: 90 } }), { soft: 50_000, hard: 90_000 });
});

test('bounds without an entry window use the window the session reported, without any the fixed defaults', () => {
  assert.deepEqual(resetBounds({}, 100_000), { soft: 50_000, hard: 75_000 });
  assert.deepEqual(resetBounds(undefined, 100_000), { soft: 50_000, hard: 75_000 });
  assert.deepEqual(resetBounds(undefined, undefined), { soft: 150_000, hard: 200_000 });
});

test('a lower soft percent resets earlier; a percent of 0 switches that bound off and survives the cap', () => {
  assert.deepEqual(resetBounds({ contextWindow: 200_000, reset: { softPercent: 20 } }), { soft: 40_000, hard: 150_000 });
  assert.deepEqual(resetBounds({ contextWindow: 200_000, reset: { softPercent: 0 } }), { soft: 0, hard: 150_000 });
  assert.equal(resetLimit(resetBounds({ contextWindow: 200_000, reset: { softPercent: 0 } }).soft, 200_000), 0);
});

test('limit is min(cap, 60% of the window), 200k window until known, 0 disables', () => {
  assert.equal(resetLimit(200_000), 200_000); // window unknown: the plain bound
  assert.equal(resetLimit(200_000, 200_000), 120_000);
  assert.equal(resetLimit(200_000, 1_000_000), 200_000);
  assert.equal(resetLimit(100_000, 1_000_000), 100_000);
  assert.equal(resetLimit(0, 1_000_000), 0);
});

test('header figure: the entry window wins over the session max, the bounds clamped, hard off shows the window', () => {
  // a gateway that reports a wrong 1000k window while the entry says 500k: the entry is the truth
  assert.deepEqual(contextFigure({ contextWindow: 500_000 }, 1_000_000), { window: 500_000, soft: 250_000, cap: 375_000 });
  assert.deepEqual(contextFigure({ contextWindow: 100_000, reset: { softPercent: 20, hardPercent: 90 } }, 200_000), { window: 100_000, soft: 20_000, cap: 90_000 });
  // without an entry: the session window, the default percents, the cap clamped to 60% of it
  assert.deepEqual(contextFigure(undefined, 200_000), { window: 200_000, soft: 100_000, cap: 120_000 });
  // a hard percent of 0 switches the reset off: nothing to warn about before the window itself
  assert.deepEqual(contextFigure({ contextWindow: 100_000, reset: { hardPercent: 0 } }, 200_000), { window: 100_000, soft: 50_000, cap: 100_000 });
});

test('alert threshold: the entry soft bound, the fixed fallback, the session-max cap', () => {
  assert.equal(alertThreshold({ contextWindow: 500_000, reset: { softPercent: 50, hardPercent: 75 } }), 250_000); // the entry's window and percents
  assert.equal(alertThreshold({ contextWindow: 200_000, reset: { softPercent: 25 } }), 50_000); // a small window alerts early
  assert.equal(alertThreshold(undefined), 200_000); // no connection or model entry: the fixed fallback
  assert.equal(alertThreshold(undefined, 100_000), 200_000); // deliberate: the fallback ignores the session cap
  assert.equal(alertThreshold({ contextWindow: 500_000, reset: { softPercent: 50 } }, 300_000), 180_000); // capped to 60% of the window the session reported
  assert.equal(alertThreshold({ contextWindow: 500_000, reset: { softPercent: 50 } }, 1_000_000), 250_000); // a bigger session window does not raise it
  assert.equal(alertThreshold({}, 100_000), 50_000); // no configured window: the session window's soft percent
  assert.equal(alertThreshold({ contextWindow: 200_000, reset: { softPercent: 0 } }), 200_000); // the bound off: the fallback keeps the cost protection
});

test('hard bound acts at once, soft bound only when calm, 0 switches off', () => {
  const b = { soft: 120_000, hard: 150_000 };
  assert.deepEqual(atResult('none', 100_000, b, true, true), { phase: 'none' });
  assert.deepEqual(atResult('none', 130_000, b, false, true), { phase: 'none' }); // soft, but an agent runs
  assert.deepEqual(atResult('none', 130_000, b, true, true), { phase: 'saving', act: 'ask' });
  assert.deepEqual(atResult('none', 160_000, b, false, true), { phase: 'saving', act: 'ask' }); // hard, busy
  assert.deepEqual(atResult('saving', 160_000, b, false, true), { phase: 'saving', act: 'reset' }); // once: the save turn's result resets
  assert.deepEqual(atResult('none', 160_000, b, true, false), { phase: 'saving', act: 'reset' }); // no notes: nothing to save
  assert.deepEqual(atResult('none', 130_000, { soft: 0, hard: 150_000 }, true, true), { phase: 'none' });
  assert.deepEqual(atResult('none', 160_000, { soft: 0, hard: 150_000 }, false, true), { phase: 'saving', act: 'ask' });
  assert.deepEqual(atResult('none', 999_999, { soft: 120_000, hard: 0 }, true, true), { phase: 'none' });
});

test('a queue the SDK merged or never reports cannot block hard or saving; only soft waits for it', () => {
  const b = { soft: 120_000, hard: 150_000 };
  // `calm` already folds in "SDK queue empty": a queue that stays non-empty (merged sends) is a permanently not-calm soft check.
  assert.deepEqual(atResult('none', 130_000, b, false, true), { phase: 'none' });
  assert.deepEqual(atResult('none', 151_000, b, false, true), { phase: 'saving', act: 'ask' });
  assert.deepEqual(atResult('saving', 10_000, b, false, true), { phase: 'saving', act: 'reset' }); // the context may have shrunk: still resets
});

test('seed carries unhandled messages as work and handled ones as done, after the facts', () => {
  const seed = resetSeed({ workspace: 'W', agents: [], last: 'L', unhandled: ['QUEUED-ONE', 'QUEUED-TWO'], handled: [{ text: 'DONE-MSG', reply: 'DONE-REPLY' }] });
  assert.ok(seed.indexOf('QUEUED-ONE') > seed.indexOf('Agents:') && seed.includes('QUEUED-TWO'));
  assert.match(seed, /do not redo them[^]*DONE-MSG\n=> DONE-REPLY/);
  assert.match(seed, /handle them now:\nQUEUED-ONE/);
});

test('seed without a workspace notes folder warns about staleness but names no open-items file', () => {
  const seed = resetSeed({ workspace: 'W', agents: [], last: 'LAST', unhandled: [], handled: [] });
  assert.match(seed, /may be stale/);
  assert.ok(!seed.includes('open-items.md') && !seed.includes("Treat every '- [ ]'"));
});

test('seed names workspace, notes, agents and last text, and is capped', () => {
  const agents = [{ id: 'a-1', name: 'A', status: 'running', repo: '/r', branch: 'jarvis/a-1', lastText: 'x'.repeat(500) }, { id: 'b-2', name: 'B', status: 'idle', branch: 'jarvis/b-2', lastText: '' }, { id: 'g-7', name: 'G', status: 'idle', repo: '/r', branch: 'jarvis/g-7-1a2b3c4d', lastText: '' }]; // a logist: the branch ends in the workspace hash
  const seed = resetSeed({ workspace: 'W', project: '/p', notes: '/n', wsNotes: '/n/workspaces/w-1', agents, last: 'LAST', unhandled: ['REPORT'], handled: [] });
  assert.match(seed, /may be stale/);
  assert.match(seed, /Treat every '- \[ \]' item as not verified: keep its '\[ \]' state\. Do not sweep all items or spawn check agents for all of them; a check delegated to an agent for one item you act on is fine\. Close an item only on evidence already present in an agent report of this goal \(VERDICT: verified naming its check\) or from a check an agent was delegated; never run the check yourself\. Write it as '- \[x\] <text> verified <date>: <check>'\. Never drop an item you did not verify, unless the user says it is done\./);
  for (const s of ['[context reset]', 'same workspace "W"', 'do not tell the user to start a new workspace', '/n', 'status.md', '- a-1 (A): running, repo /r, branch jarvis/a-1', '- g-7 (G): idle, repo /r, branch jarvis/g-7-1a2b3c4d', '- b-2 (B): idle', 'LAST', 'REPORT']) assert.ok(seed.includes(s), s);
  assert.ok(!seed.includes('x'.repeat(301)));
  const many = Array.from({ length: 100 }, (_, i) => ({ id: `i${i}`, name: 'n', status: 'idle', branch: `jarvis/i${i}`, lastText: 'y'.repeat(400) }));
  const big = resetSeed({ workspace: 'W', agents: many, last: 'z'.repeat(5000), unhandled: ['q'.repeat(5000)], handled: [{ text: 'h'.repeat(900), reply: 'r'.repeat(900) }] });
  assert.ok(big.length <= 16_001);
  assert.match(big, /… and \d+ more/);
  assert.ok(big.includes('zzz') && big.includes('qqq')); // last text and late messages survive many agents
});

test('force resets or asks whatever the size and the bounds', () => {
  const b = { soft: 120_000, hard: 150_000 };
  assert.deepEqual(atResult('none', 1_000, b, false, true, true), { phase: 'saving', act: 'ask' });
  assert.deepEqual(atResult('none', 1_000, b, false, false, true), { phase: 'saving', act: 'reset' });
  assert.deepEqual(atResult('none', 1_000, { soft: 0, hard: 0 }, false, true, true), { phase: 'saving', act: 'ask' }); // automatic reset off
  assert.deepEqual(atResult('saving', 1_000, b, false, true, true), { phase: 'saving', act: 'reset' });
});

test('seed names each pipeline that still works, with its counts and the tools to use', () => {
  const seed = resetSeed({ workspace: 'W', agents: [], last: 'L', unhandled: [], handled: [], pipelines: ['Pipeline demo (running): 4 of all done, 2 in progress, 1 retrying, 0 escalated. Call pipeline_status("demo") before acting; report lines marked [pipeline] need pipeline_advance.'] });
  assert.ok(seed.indexOf('Pipeline demo (running): 4 of all done') > 0 && seed.indexOf('Pipeline demo') < seed.indexOf('Agents:'));
  assert.match(seed, /pipeline_status\("demo"\)[^]*need pipeline_advance/);
  assert.ok(!resetSeed({ workspace: 'W', agents: [], last: 'L', unhandled: [], handled: [] }).includes('Pipeline '));
});

test('restart cut note: one note listing uncovered agents, none for covered, empty or logist-only cuts', () => {
  const covered = new Set(['p-1']);
  const logist = (id: string) => id.startsWith('log-');
  // pipeline-covered agents are left out, the rest are one note
  const note = restartCutNote(['p-1', 'c-1', 'c-2', 'arbiter', 'log-1'], covered, logist);
  assert.match(note!, /^\[restart\] Agents c-1, c-2 were interrupted by the server restart: no report will come from them on its own\. Resume each with send_to_agent if its work matters, or stop it with stop_agent if it does not\.$/);
  // nothing cut, only pipeline-covered cuts, only the arbiter or only logists: no note
  assert.equal(restartCutNote([], covered, logist), undefined);
  assert.equal(restartCutNote(['p-1'], covered, logist), undefined);
  assert.equal(restartCutNote(['arbiter'], covered, logist), undefined);
  assert.equal(restartCutNote(['log-1'], covered, logist), undefined);
});
