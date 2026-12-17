#!/usr/bin/env python3
"""Metric collector example: prints the entries of values.json (next to this file) as metrics.

An entry is {"label", "value", and any other metric field}; its key is the metric id.
A missing or unreadable file is a failed poll (non-zero exit, message on stderr).
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path


def main() -> int:
    try:
        data = json.loads((Path(__file__).parent / "values.json").read_text())
    except (OSError, ValueError) as e:
        print(f"cannot read values.json: {e}", file=sys.stderr)
        return 1
    metrics = [{"id": k, **v} for k, v in data.items()]
    print(json.dumps({"schema": 1, "checked": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "metrics": metrics}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
