#!/bin/sh
# Screenshots of every visual state of the Metric collectors dialog: the entry point for
# scripts/shots/metrics-dialog-shots.spec.ts. Produces one png per state plus manifest.json in the outdir,
# and prints the state -> png mapping with file sizes when done.
#
# usage: scripts/shots/metrics-dialog-shots.sh [outdir]
#   outdir  the first argument, else $SHOTS_DIR (the only default the sibling shots specs have: with
#           neither set the run refuses to start, like `npm run shots:*` without SHOTS_DIR).
#   E2E_PORT overrides the port (default 4743; 7777, the real Jarvis, is refused).
#
# The run is headless against its own throwaway server (the e2e fake SDK, a throwaway data dir, set
# up by playwright.config.ts through scripts/shots/shots.config.ts) on a spare port; a live user instance is
# never touched. Playwright starts that server and stops it by its own pid when the run ends; this
# script starts and stops nothing else. The playwright process is pinned to the two most idle cores
# of /proc/stat and niced, so it stays off the machine's way.
#
# Live mode: SHOTS_BASE_URL (e.g. http://localhost:7777) switches the same entry to
# scripts/shots/metrics-dialog-live-shots.spec.ts through scripts/shots/live-shots.config.ts, which drives the
# RUNNING instance at that URL. Nothing is booted (no port pick, and the 7777 refusal below applies
# to no server), no fixture is written, and the run is strictly read-only: it writes only
# live-*.png and manifest-live.json into the outdir. Without SHOTS_BASE_URL nothing changes.
set -eu

cd "$(dirname "$0")/../.."
out=${1:-${SHOTS_DIR:-}}
[ -n "$out" ] || { echo "no outdir: pass one as the first argument or set SHOTS_DIR" >&2; exit 1; }
if [ -n "${SHOTS_BASE_URL:-}" ]; then
  [ "$(nproc)" -ge 2 ] || { echo "need at least 2 cores" >&2; exit 1; }
  # the two cores with the highest idle share since boot (field 5 idle + 6 iowait of /proc/stat)
  cores=$(awk '$1 ~ /^cpu[0-9]+$/ { idle=$5+$6; total=$2+$3+$4+$5+$6+$7+$8+$9; printf "%.6f %s\n", (total > 0 ? idle/total : 0), substr($1, 4) }' /proc/stat | sort -rn | head -2 | cut -d' ' -f2 | paste -sd, -)
  echo "live $SHOTS_BASE_URL, cores $cores"
  mkdir -p "$out"
  rm -f "$out"/live-*.png "$out"/manifest-live.json
  nice -n 5 taskset -c "$cores" env SHOTS_DIR="$out" npx playwright test -c scripts/shots/live-shots.config.ts metrics-dialog-live-shots.spec.ts
  echo
  echo "state -> png:"
  node -e 'const fs = require("fs"); const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); for (const [k, v] of Object.entries(m)) console.log(`${k} -> ${v} (${fs.statSync(v).size} bytes)`);' "$out/manifest-live.json"
  exit 0
fi
port=${E2E_PORT:-4743}
if [ "$port" = 7777 ]; then echo "port 7777 is the real Jarvis; pick another with E2E_PORT" >&2; exit 1; fi
[ "$(nproc)" -ge 2 ] || { echo "need at least 2 cores" >&2; exit 1; }
if node -e 'const n=require("net"),s=n.connect(process.argv[1],"127.0.0.1");s.on("connect",()=>process.exit(3));s.on("error",()=>process.exit(0));setTimeout(()=>process.exit(0),1000);' "$port"; then
  : # nothing listens: the port is spare
else
  echo "port $port is busy; pick another with E2E_PORT" >&2; exit 1
fi
# the two cores with the highest idle share since boot (field 5 idle + 6 iowait of /proc/stat)
cores=$(awk '$1 ~ /^cpu[0-9]+$/ { idle=$5+$6; total=$2+$3+$4+$5+$6+$7+$8+$9; printf "%.6f %s\n", (total > 0 ? idle/total : 0), substr($1, 4) }' /proc/stat | sort -rn | head -2 | cut -d' ' -f2 | paste -sd, -)
echo "port $port, cores $cores"
mkdir -p "$out"
# only this spec's own outputs (its panel-*, dialog-*, card-dependents and wssetup-collectors-tab
# states plus its manifest), never every png of the outdir: a retake dir can hold other specs' pngs too.
rm -f "$out"/panel-*.png "$out"/dialog-*.png "$out"/card-dependents.png "$out"/wssetup-collectors-tab.png "$out"/manifest.json
nice -n 5 taskset -c "$cores" env SHOTS_DIR="$out" E2E_PORT="$port" npx playwright test -c scripts/shots/shots.config.ts metrics-dialog-shots.spec.ts
echo
echo "state -> png:"
node -e 'const fs = require("fs"); const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); for (const [k, v] of Object.entries(m)) console.log(`${k} -> ${v} (${fs.statSync(v).size} bytes)`);' "$out/manifest.json"
