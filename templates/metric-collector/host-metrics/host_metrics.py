#!/usr/bin/env python3
"""Host metrics: 1-min load, RAM, root disk, swap and, when present, the GPU, with a verdict.

Reads its thresholds from manifest.json next to this file, so a user tunes them
without touching this pinned program. Python 3 standard library only, read-only
apart from one small state file for the enter/exit hysteresis and the swap-out
delta baseline (kept in the cache folder, never in this folder).
"""
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

FOLDER = os.path.dirname(os.path.abspath(__file__))

# load_pct thresholds are fractions of the core count (load 1 min / cores * 100),
# so a hold means a sustained 1-min loadavg clearly above the core count.


def thresholds():
    with open(os.path.join(FOLDER, "manifest.json"), encoding="utf-8") as f:
        th = json.load(f).get("thresholds", {})
    return th if isinstance(th, dict) else {}


def state_file():
    cache = os.environ.get("XDG_CACHE_HOME") or os.path.join(os.path.expanduser("~"), ".cache")
    return os.path.join(cache, "jarvis", "host-metrics", "state.json")


def read_state():
    try:
        with open(state_file(), encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except Exception:
        return {}


def write_state(levels):
    try:
        p = state_file()
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(levels, f)
        os.replace(tmp, p)
    except Exception:
        pass  # without the state file every poll enters on the enter value alone


def band(value, th, prev):
    """The level of one metric, 0 ok, 1 warn, 2 bad, with hysteresis: a level entered
    on the enter value only leaves on its exit value (a lower one for low-is-bad)."""
    if not isinstance(value, (int, float)) or not isinstance(th, dict):
        return 0
    low = th.get("low_is_bad", False)

    def over(v, limit):
        return v <= limit if low else v >= limit

    prev_level = prev if isinstance(prev, int) and 0 <= prev <= 2 else 0
    bad, bad_exit = th.get("bad"), th.get("bad_exit", th.get("bad"))
    warn, warn_exit = th.get("warn"), th.get("warn_exit", th.get("warn"))
    if isinstance(bad, (int, float)) and (over(value, bad) if prev_level < 2 else over(value, bad_exit)):
        return 2
    if isinstance(warn, (int, float)) and (over(value, warn) if prev_level < 1 else over(value, warn_exit)):
        return 1
    return 0


def read_load():
    """(load1, load5, load15) or (None, None, None)."""
    try:
        with open("/proc/loadavg", encoding="ascii") as f:
            parts = f.read().split()
        return float(parts[0]), float(parts[1]), float(parts[2])
    except Exception:
        try:
            one, five, fifteen = os.getloadavg()
            return one, five, fifteen
        except Exception:
            return None, None, None


def core_count():
    try:
        return max(1, len(os.sched_getaffinity(0)))
    except Exception:
        return max(1, os.cpu_count() or 1)


def has_proc():
    """Linux reads /proc; without it the macOS tools are asked instead."""
    return os.path.exists("/proc/meminfo")


def run_tool(*argv):
    """stdout of a system tool in the C locale (a decimal point, never a comma)."""
    env = {**os.environ, "LC_ALL": "C"}
    return subprocess.run(argv, capture_output=True, text=True, timeout=5, check=True, env=env).stdout


def vm_stat():
    """(page size in bytes, {counter name: pages}) of the macOS vm_stat."""
    out = run_tool("/usr/bin/vm_stat")
    page = int(re.search(r"page size of (\d+) bytes", out).group(1))
    return page, {k.strip('"'): int(v) for k, v in re.findall(r"^(.+?):\s+(\d+)\.?$", out, re.M)}


def read_ram_macos():
    """The "Memory Used" of Activity Monitor: app memory (anonymous pages that are not
    purgeable), wired and compressed. Cached files count as free, like MemAvailable."""
    total = int(run_tool("/usr/sbin/sysctl", "-n", "hw.memsize"))
    page, n = vm_stat()
    used = page * (n["Anonymous pages"] - n["Pages purgeable"]
                   + n["Pages wired down"] + n["Pages occupied by compressor"])
    used = min(max(used, 0), total)
    return round(used / total * 100, 1), round(used / 1e9, 1), round((total - used) / 1e9, 1)


def read_ram():
    """(used_pct, used_gb, free_gb) or (None, None, None)."""
    try:
        if not has_proc():
            return read_ram_macos()
        info = {}
        with open("/proc/meminfo", encoding="ascii") as f:
            for line in f:
                key, rest = line.split(":", 1)
                info[key] = float(rest.split()[0]) * 1024
        total, avail = info.get("MemTotal"), info.get("MemAvailable", info.get("MemFree"))
        if total and avail is not None:
            return round((total - avail) / total * 100, 1), round((total - avail) / 1e9, 1), round(avail / 1e9, 1)
    except Exception:
        pass
    return None, None, None


def read_disk():
    """(free_pct, free_gb) of the root filesystem, or (None, None)."""
    try:
        st = os.statvfs("/")
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
        if total <= 0:
            return None, None
        return round(free / total * 100, 1), round(free / 1e9, 1)
    except Exception:
        return None, None


def read_swap_macos():
    """(used_pct, used_gb) from vm.swapusage. macOS makes swap files on demand, so a
    total of 0 is swap that was not needed yet: 0% used, not a missing value."""
    out = run_tool("/usr/sbin/sysctl", "-n", "vm.swapusage")
    unit = {"K": 2 ** 10, "M": 2 ** 20, "G": 2 ** 30}
    size = {k: float(v) * unit[u] for k, v, u in re.findall(r"(total|used) = ([\d.]+)([KMG])", out)}
    total, used = size["total"], size["used"]
    return round(used / total * 100, 1) if total else 0.0, round(used / 1e9, 1)


def read_swap():
    """(used_pct, used_gb, pswpout_total), each None when unknown: /proc/meminfo and
    /proc/vmstat, or sysctl and vm_stat on macOS. pswpout is the cumulative pages
    swapped out since boot, the raw counter behind vmstat's so column."""
    if not has_proc():
        used_pct = used_gb = pswpout = None
        try:
            used_pct, used_gb = read_swap_macos()
        except Exception:
            pass
        try:
            pswpout = float(vm_stat()[1]["Swapouts"])
        except Exception:
            pass
        return used_pct, used_gb, pswpout
    used_pct = used_gb = pswpout = None
    try:
        info = {}
        with open("/proc/meminfo", encoding="ascii") as f:
            for line in f:
                key, rest = line.split(":", 1)
                info[key] = float(rest.split()[0]) * 1024
        total, free = info.get("SwapTotal"), info.get("SwapFree")
        if total and free is not None:
            used_pct = round((total - free) / total * 100, 1)
            used_gb = round((total - free) / 1e9, 1)
    except Exception:
        pass
    try:
        with open("/proc/vmstat", encoding="ascii") as f:
            for line in f:
                if line.startswith("pswpout "):
                    pswpout = float(line.split()[1])
    except Exception:
        pass
    return used_pct, used_gb, pswpout


def swap_out_mbs(pswpout, prev):
    """MB/s swapped out since the previous poll, or None without two samples: the
    rate needs the counter of the last run from the state file. The counter never
    falls but a reboot resets it, so a negative delta reads as 0."""
    prev_out, prev_at = prev.get("pswpout"), prev.get("pswp_at")
    if pswpout is None or not isinstance(prev_out, (int, float)) or not isinstance(prev_at, (int, float)):
        return None
    dt = time.time() - prev_at
    if dt <= 0:
        return None
    try:
        page = os.sysconf("SC_PAGE_SIZE")
    except (ValueError, OSError, AttributeError):
        return None
    return round(max(0.0, (pswpout - prev_out) * page) / dt / 1e6, 1)


def read_gpu():
    """(name, vram_used_pct, util_pct) or (None, None, None): nvidia-smi is strictly
    optional, a missing card or tool is a null value, never an error state."""
    try:
        r = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, check=True)
        name, used, total, util = (p.strip() for p in r.stdout.splitlines()[0].split(","))
        total_n, used_n, util_n = float(total), float(used), float(util)
        vram = round(used_n / total_n * 100, 1) if total_n > 0 else None
        return name, vram, round(util_n, 1)
    except Exception:
        return None, None, None


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def main():
    th = thresholds()
    prev = read_state()
    cores = core_count()
    load1, load5, load15 = read_load()
    load_pct = round(load1 / cores * 100, 1) if load1 is not None else None
    ram_pct, ram_gb, ram_free = read_ram()
    disk_pct, disk_gb = read_disk()
    swap_pct, swap_gb, pswpout = read_swap()
    swap_out = swap_out_mbs(pswpout, prev)
    gpu, vram_pct, gpu_util = read_gpu()

    levels = {
        "load_pct": band(load_pct, th.get("load_pct"), prev.get("load_pct")),
        "ram_used_pct": band(ram_pct, th.get("ram_used_pct"), prev.get("ram_used_pct")),
        "disk_free_pct": band(disk_pct, th.get("disk_free_pct"), prev.get("disk_free_pct")),
        # macOS grows its swap files on demand, so the used share is high with no pressure:
        # there only the swap-out rate counts for the verdict.
        "swap_used_pct": band(swap_pct if has_proc() else None, th.get("swap_used_pct"), prev.get("swap_used_pct")),
        "swap_out": band(swap_out, th.get("swap_out"), prev.get("swap_out")),
        "vram_used_pct": band(vram_pct, th.get("vram_used_pct"), prev.get("vram_used_pct")),
    }
    write_state({**levels, "pswpout": pswpout, "pswp_at": time.time()})

    state_of = ("ok", "warn", "bad")
    worst = max(levels.values())
    verdict = ("ok", "hold", "bad")[worst]
    trips = []
    if worst:
        names = {"load_pct": f"load {load1} of {cores} cores", "ram_used_pct": f"RAM {ram_pct}%",
                 "disk_free_pct": f"root disk {disk_pct}% free", "swap_used_pct": f"swap {swap_pct}%",
                 "swap_out": f"swap-out {swap_out} MB/s", "vram_used_pct": f"VRAM {vram_pct}%"}
        trips = [names[k] for k, v in levels.items() if v]
    reason = ", ".join(trips) if trips else "all good"

    def state(key):
        return {"state": state_of[levels[key]]} if key in levels else {}

    metrics = [
        {"id": "verdict", "label": "Verdict", "value": verdict, "state": state_of[worst], "always": True},
        {"id": "load1", "label": "Load 1 min", "value": load1, **state("load_pct"), "always": True},
        {"id": "ram_used_pct", "label": "RAM used", "unit": "%", "value": ram_pct, **state("ram_used_pct"), "always": True},
        {"id": "disk_free_pct", "label": "Disk free", "unit": "%", "value": disk_pct, **state("disk_free_pct"), "always": True},
        {"id": "swap_used_pct", "label": "Swap used", "unit": "%", "value": swap_pct, **state("swap_used_pct"), "always": True},
        {"id": "reason", "label": "Reason", "value": reason, "text": True, "default": False},
        {"id": "core_load", "label": "Core load", "unit": "%", "value": load_pct, **state("load_pct"), "default": False},
        {"id": "cores", "label": "Cores", "value": cores, "default": False},
        {"id": "load5", "label": "Load 5 min", "value": load5, "default": False},
        {"id": "load15", "label": "Load 15 min", "value": load15, "default": False},
        {"id": "ram_used_gb", "label": "RAM used", "unit": "GB", "value": ram_gb, "default": False},
        {"id": "ram_free_gb", "label": "RAM free", "unit": "GB", "value": ram_free, "default": False},
        {"id": "disk_free_gb", "label": "Disk free", "unit": "GB", "value": disk_gb, "default": False},
        {"id": "swap_used_gb", "label": "Swap used", "unit": "GB", "value": swap_gb, "default": False},
        {"id": "swap_out", "label": "Swap out", "unit": "MB/s", "value": swap_out, **state("swap_out"), "default": False},
        {"id": "gpu_name", "label": "GPU", "value": gpu, "default": False},
        {"id": "vram_used_pct", "label": "VRAM used", "unit": "%", "value": vram_pct, **state("vram_used_pct"), "default": False},
        {"id": "gpu_util", "label": "GPU util", "unit": "%", "value": gpu_util, "default": False},
    ]
    print(json.dumps({"schema": 1, "checked": now(), "metrics": metrics}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
