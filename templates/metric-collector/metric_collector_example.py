#!/usr/bin/env python3
"""Skeleton of a Jarvis metric collector (output schema v1).

Usage: metric_collector_example.py

Prints exactly one JSON object. Replace `read_metrics()` with the real read of
your system. Read-only and deterministic: no LLM, no `claude`, no login.
"""
import json
import sys
from datetime import datetime, timezone


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_metrics() -> list[dict]:
    """Return the current metrics. Replace with a real read (one scrape per poll)."""
    queued, running, hit_ratio = 4, 12, 0.83
    warn_queued, bad_queued = 20, 100
    verdict = "ok" if queued < warn_queued else "hold" if queued < bad_queued else "bad"
    return [
        {"id": "running", "label": "Running requests", "group": "Load", "value": running, "always": True},
        {"id": "queued", "label": "Queued requests", "group": "Load", "value": queued},
        # ratios 0..1 are printed as 0..100 with unit "%"
        {"id": "hit_ratio", "label": "Cache hit rate", "group": "Cache", "value": round(hit_ratio * 100, 1), "unit": "%", "range": [0, 100], "default": False},
        {"id": "verdict", "label": "Verdict", "value": verdict, "state": {"ok": "ok", "hold": "warn", "bad": "bad"}[verdict], "always": True},
        {"id": "reason", "label": "Reason", "value": f"queued {queued}", "text": True},
    ]


def main() -> int:
    try:
        out = {"schema": 1, "checked": now(), "metrics": read_metrics()}
    except Exception as e:  # a failed read: non-zero exit, the last stderr line is the error shown
        print(f"read failed: {e}", file=sys.stderr)
        return 1
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
