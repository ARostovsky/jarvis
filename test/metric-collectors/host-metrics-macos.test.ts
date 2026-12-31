// The macOS path of the bundled host-metrics collector: RAM and swap from sysctl and vm_stat. The tools are stubbed in
// the loaded module with captured output, so the path runs on any host, with or without /proc.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '../../templates/metric-collector/host-metrics/host_metrics.py');

// 16 KiB pages, 64 GiB of memory. Used: (1877361 - 171605 + 411642 + 783210) pages.
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               30457.
Pages active:                           1448529.
Pages inactive:                         1462596.
Pages wired down:                        411642.
Pages purgeable:                         171605.
"Translation faults":                4551051147.
File-backed pages:                      1034391.
Anonymous pages:                        1877361.
Pages stored in compressor:             2008946.
Pages occupied by compressor:            783210.
Swapins:                                3143708.
Swapouts:                               3771821.
`;
const TOOLS = { 'hw.memsize': '68719476736\n', 'vm.swapusage': 'total = 5120.00M  used = 3405.25M  free = 1714.75M  (encrypted)\n', vm_stat: VM_STAT };

// Loads the script, replaces the /proc check and the tools (a tool with no output fails, as a missing program does), evaluates one expression.
const py = (expr: string, tools: Partial<typeof TOOLS> = TOOLS): any => JSON.parse(execFileSync('python3', ['-c', `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("hm", ${JSON.stringify(SCRIPT)})
hm = importlib.util.module_from_spec(spec); spec.loader.exec_module(hm)
tools = json.loads(${JSON.stringify(JSON.stringify(tools))})
def run_tool(*argv):
    key = argv[-1].rsplit("/", 1)[-1]
    if key not in tools: raise FileNotFoundError(argv[0])
    return tools[key]
hm.has_proc = lambda: False
hm.run_tool = run_tool
print(json.dumps(${expr}))`], { encoding: 'utf8' }));

test('macOS RAM: app memory, wired and compressed pages of the total, cached files count as free', () => {
  assert.deepEqual(py('hm.read_ram()'), [69.2, 47.5, 21.2]);
});

test('macOS swap: used share and GB from vm.swapusage, the swap-out counter from vm_stat; no swap file yet is 0%', () => {
  assert.deepEqual(py('hm.read_swap()'), [66.5, 3.6, 3771821]);
  assert.deepEqual(py('hm.read_swap()', { ...TOOLS, 'vm.swapusage': 'total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)\n' }), [0, 0, 3771821]);
});

test('no /proc and no macOS tools: null values, never an exception', () => {
  assert.deepEqual(py('[hm.read_ram(), hm.read_swap()]', {}), [[null, null, null], [null, null, null]]);
});

test('macOS verdict: a high used share of the on-demand swap files is shown but does not trip it, a swap-out rate does', () => {
  const env = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = mkdtempSync(join(tmpdir(), 'jarvis-hm-macos-'));
  try {
    const poll = (tools: Partial<typeof TOOLS>, prev = '{}') => {
      const out = py(`(setattr(hm, "read_state", lambda: ${prev}), setattr(hm, "read_load", lambda: (0.1, 0.1, 0.1)), setattr(hm, "read_disk", lambda: (50.0, 100.0)), setattr(hm, "read_gpu", lambda: (None, None, None)), setattr(sys, "stdout", __import__("io").StringIO()), hm.main(), sys.stdout.getvalue(), setattr(sys, "stdout", sys.__stdout__))[6]`, tools);
      return Object.fromEntries(JSON.parse(out).metrics.map((m: any) => [m.id, m]));
    };
    const full = poll({ ...TOOLS, 'vm.swapusage': 'total = 1024.00M  used = 1000.00M  free = 24.00M  (encrypted)\n' });
    assert.deepEqual([full.swap_used_pct.value, full.swap_used_pct.state, full.verdict.value], [97.7, 'ok', 'ok']);
    assert.equal(full.ram_used_pct.value, 69.2);
    const busy = poll(TOOLS, '{"pswpout": 0, "pswp_at": hm.time.time() - 60}');
    assert.deepEqual([busy.swap_out.state, busy.verdict.value], ['bad', 'bad']);
  } finally { if (env === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = env; }
});
