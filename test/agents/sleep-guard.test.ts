// The anti-sleep guard of the live SDK gate (src/agents/sleep-guard.ts): a blind foreground sleep over
// SLEEP_LIMIT_S is refused with the harness explanation; short, conditional and backgrounded sleeps pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blindSleepS, sleepHooks, sleepRefusal, SLEEP_LIMIT_S } from '../../src/agents/sleep-guard.ts';

test('a blind foreground sleep over the limit is refused with a non-empty explanation', () => {
  for (const cmd of [
    'sleep 60',
    'sleep 300 && cat x',
    'sleep 31',
    'npm test; sleep 45',
    'sleep 20; sleep 20',
    'sleep 2m',
    'FOO=1 sleep 60 > /dev/null',
    'sleep 60; for f in /tmp/*.log; do tail $f; done', // a control word in another segment must not mask the blind sleep
    'sleep 120; for f in /tmp/*.log; do tail $f; done',
    'sleep 45; echo done',
    'echo hi; sleep 90',
  ]) {
    const msg = sleepRefusal('Bash', { command: cmd });
    assert.ok(msg, cmd);
    assert.match(msg!, /end the turn instead of sleeping or polling/, cmd);
    assert.match(msg!, /harness re-invokes this session when a background command or sub-agent finishes/, cmd);
    assert.match(msg!, /run_in_background: true/, cmd);
  }
});

test('short, conditional, shell-backgrounded or tool-backgrounded sleeps pass, and only Bash is checked', () => {
  for (const cmd of [
    'sleep 20', // at or under the limit
    'sleep 0.5',
    'while ! curl -s localhost:7777 > /dev/null; do sleep 5; done', // a loop is a conditional wait
    'for i in 1 2 3; do sleep 5; done', // short sleeps repeated in a loop body stay conditional
    'while ! curl -s localhost:7777 > /dev/null\ndo\n  sleep 60\ndone', // a multiline construct keeps its body conditional
    'if ! test -f /tmp/x\nthen\n  sleep 60\nfi',
    'sleep 5 && test -f /tmp/x && break', // a watch pattern with an early exit
    'if ! test -f /tmp/x; then sleep 60; fi',
    'sleep 60 &', // the shell backgrounds it
    'sleep $N', // an unknown duration is not provably over the limit
    'echo done',
    'sleep 20 # sleep 60', // a comment's numbers are not commands
  ]) {
    assert.equal(sleepRefusal('Bash', { command: cmd }), undefined, cmd);
  }
  assert.equal(sleepRefusal('Bash', { command: 'sleep 600', run_in_background: true }), undefined, 'a background run blocks nothing');
  assert.equal(sleepRefusal('Edit', { file_path: '/tmp/x' }), undefined);
  assert.equal(sleepRefusal('Bash', {}), undefined);
  assert.equal(sleepRefusal('Bash', { command: 60 }), undefined);
});

test('blindSleepS sums every top-level sleep segment and nothing else', () => {
  assert.equal(blindSleepS('sleep 20; sleep 20'), 40);
  assert.equal(blindSleepS('cat x; sleep 45; echo done'), 45);
  assert.equal(blindSleepS('sleep 300 && cat x'), 300);
  assert.equal(blindSleepS('sleep 2m'), 120);
  assert.equal(blindSleepS('sleep 90m'), 5400);
  assert.equal(blindSleepS('sleep 20'), 20); // under the limit: the caller allows it
  assert.equal(blindSleepS('while true; do sleep 5; done'), 0);
  assert.equal(blindSleepS('for i in 1 2 3; do sleep 5; done'), 0);
  assert.equal(blindSleepS('while ! curl -s localhost:7777 > /dev/null\ndo\n  sleep 60\ndone'), 0); // the construct spans segments
  assert.equal(blindSleepS('if ! test -f /tmp/x\nthen\n  sleep 60\nfi'), 0);
  assert.equal(blindSleepS('sleep 60; for f in /tmp/*.log; do tail $f; done'), 60); // judged per segment
  assert.equal(blindSleepS('echo hi; sleep 90'), 90);
  assert.equal(blindSleepS('echo "sleep 600"'), 0); // shortcut: quoted commands are not parsed
  assert.equal(SLEEP_LIMIT_S, 30);
});

// The PreToolUse hook is the seam that reaches auto mode, where canUseTool never sees a classifiable-safe call.
test('the PreToolUse hook denies a blind foreground sleep over the limit and passes the rest', async () => {
  const [matcher] = sleepHooks();
  assert.equal(matcher.matcher, 'Bash');
  const call = (toolName: string, toolInput: unknown) =>
    matcher.hooks[0]({ session_id: 's', transcript_path: '', cwd: '/', hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput, tool_use_id: 't' }, 't', { signal: new AbortController().signal });
  const denied = (await call('Bash', { command: 'sleep 60' })) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(denied.hookSpecificOutput?.permissionDecisionReason ?? '', /end the turn instead of sleeping or polling/);
  assert.deepEqual(await call('Bash', { command: 'sleep 20' }), {});
  assert.deepEqual(await call('Bash', { command: 'sleep 600', run_in_background: true }), {});
});
