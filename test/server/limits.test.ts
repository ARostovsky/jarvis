import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitProps, limitedCommand, limitsFromEnv, probe } from '../../src/server/limits.ts';

const G = 1024 ** 3;
const cmd = ['node', 'server.ts'];

test('no config: command unchanged, no note, probe not run', () => {
  assert.deepEqual(limitedCommand(cmd, limitsFromEnv({}), 8, 16 * G, () => assert.fail('probed')), { argv: cmd });
  assert.deepEqual(limitsFromEnv({ JARVIS_LIMIT_CPU: ' ' }), { cpu: undefined, memory: undefined, memoryMax: undefined, swapMax: undefined, tasks: undefined });
});

test('percent math', () => {
  assert.deepEqual(limitProps({ cpu: '50%', memory: '25%', memoryMax: '50%' }, 8, 16 * G), ['CPUQuota=400%', `MemoryHigh=${4 * G}`, `MemoryMax=${8 * G}`]);
  assert.deepEqual(limitProps({ cpu: '12.5%', memory: '1.5G' }, 3, G), ['CPUQuota=38%', 'MemoryHigh=1.5G']);
  assert.deepEqual(limitProps({ memory: '44G', swapMax: '2G', tasks: '64' }, 4, G), ['MemoryHigh=44G', 'MemorySwapMax=2G', 'TasksMax=64']);
});

test('wrapped argv', () => {
  const wrapper = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=jarvis.slice', '-p', 'CPUQuota=200%', '-p', 'TasksMax=10', '--'];
  let probed: string[] = [];
  const { argv, note } = limitedCommand(cmd, { cpu: '100%', tasks: '10' }, 2, G, (w) => ((probed = w), ''));
  assert.equal(note, undefined);
  assert.deepEqual(probed, wrapper, 'the probe runs the same wrapper, so a value systemd rejects is caught before the daemon spawn');
  assert.deepEqual(argv, [...wrapper, ...cmd]);
});

test('skipped when systemd is unusable or a value is bad', () => {
  const a = limitedCommand(cmd, { tasks: '10' }, 2, G, () => 'Failed to connect to bus');
  assert.deepEqual(a.argv, cmd);
  assert.match(a.note!, /^limits skipped: systemd-run --user failed \(Failed to connect to bus\)$/);
  for (const [l, name] of [[{ cpu: 'lots' }, 'CPU'], [{ cpu: '0%' }, 'CPU'], [{ cpu: '150%' }, 'CPU'], [{ memory: '44g' }, 'MEMORY'], [{ memoryMax: '0' }, 'MEMORY_MAX'], [{ memoryMax: '0%' }, 'MEMORY_MAX'], [{ swapMax: '-1G' }, 'SWAP_MAX'], [{ tasks: '0' }, 'TASKS'], [{ tasks: '1.5' }, 'TASKS']] as const) {
    const b = limitedCommand(cmd, l, 2, G, () => assert.fail('probed'));
    assert.deepEqual(b.argv, cmd);
    assert.match(b.note!, new RegExp(`^limits skipped: JARVIS_LIMIT_${name}: `));
  }
});

test('probe runs the real wrapper', { skip: process.platform !== 'linux' }, () => {
  assert.notEqual(probe(['/nonexistent/systemd-run', '--']), '');
});
