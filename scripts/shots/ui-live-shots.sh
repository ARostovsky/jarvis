#!/bin/sh
# Live screenshots of every refactored UI of a RUNNING Jarvis instance: the entry point for the
# *-live-shots.spec.ts specs of scripts/shots/ (runners, pipelines, escalate, connections, Workspace setup,
# the small dialogs and the panels; the Metric collectors live spec joins the same run). Same
# contract as scripts/shots/metrics-dialog-shots.sh in live mode: SHOTS_BASE_URL selects the running
# instance, nothing is booted, no fixture is written and the run is strictly read-only; it writes
# only live-*.png and manifest-live.json into the outdir. Without SHOTS_BASE_URL the run refuses
# to start (there is no isolated mode here; metrics-dialog-shots.sh has one for the collectors).
#
# usage: scripts/shots/ui-live-shots.sh [outdir]
#   outdir  the first argument, else $SHOTS_DIR (with neither set the run refuses to start).
#   SHOTS_BASE_URL is required, e.g. SHOTS_BASE_URL=http://localhost:7777.
# The playwright process is pinned to the two most idle cores of /proc/stat and niced, so it stays
# off the machine's way.
set -eu

cd "$(dirname "$0")/../.."
out=${1:-${SHOTS_DIR:-}}
[ -n "$out" ] || { echo "no outdir: pass one as the first argument or set SHOTS_DIR" >&2; exit 1; }
[ -n "${SHOTS_BASE_URL:-}" ] || { echo "live shots need SHOTS_BASE_URL, e.g. SHOTS_BASE_URL=http://localhost:7777" >&2; exit 1; }
[ "$(nproc)" -ge 2 ] || { echo "need at least 2 cores" >&2; exit 1; }
# the two cores with the highest idle share since boot (field 5 idle + 6 iowait of /proc/stat)
cores=$(awk '$1 ~ /^cpu[0-9]+$/ { idle=$5+$6; total=$2+$3+$4+$5+$6+$7+$8+$9; printf "%.6f %s\n", (total > 0 ? idle/total : 0), substr($1, 4) }' /proc/stat | sort -rn | head -2 | cut -d' ' -f2 | paste -sd, -)
echo "live $SHOTS_BASE_URL, cores $cores"
mkdir -p "$out"
rm -f "$out"/live-*.png "$out"/manifest-live.json
nice -n 5 taskset -c "$cores" env SHOTS_DIR="$out" npx playwright test -c scripts/shots/live-shots.config.ts
echo
echo "state -> png:"
node -e 'const fs = require("fs"); const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); for (const [k, v] of Object.entries(m)) console.log(`${k} -> ${v} (${fs.statSync(v).size} bytes)`);' "$out/manifest-live.json"
