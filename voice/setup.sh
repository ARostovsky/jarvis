#!/usr/bin/env bash
# Creates the voice venv and downloads the Whisper model (the only network step; the sidecar never downloads).
# The venv is voice/.venv in a checkout. In an installed copy (marked by .installed) it is <prefix>/voice-venv, outside the version dir, so an upgrade keeps it. JARVIS_VOICE_VENV overrides.
# Usage: voice/setup.sh [model...]   (default: ${JARVIS_VOICE_MODEL:-large-v3} plus large-v3-turbo, the CPU/fallback model)
set -euo pipefail
cd -P "$(dirname "$0")"
VENV="${JARVIS_VOICE_VENV:-}"
if [ -z "$VENV" ]; then
  if [ -f ../.installed ]; then VENV="$(cd -P .. && dirname "$(pwd)")/voice-venv"; else VENV="$(pwd)/.venv"; fi  # keep in step with voiceVenvPython in src/voice/voice.ts
fi
[ $# -gt 0 ] || set -- "${JARVIS_VOICE_MODEL:-large-v3}" large-v3-turbo
PY="${JARVIS_VOICE_PYTHON_BASE:-python3}"
[ -x "$VENV/bin/pip" ] || "$PY" -m venv --clear "$VENV"  # --clear: a half-made venv recovers
"$VENV/bin/python" -m pip install --quiet --upgrade pip
"$VENV/bin/python" -m pip install --quiet faster-whisper numpy nvidia-cublas-cu12 "nvidia-cudnn-cu12==9.*"  # same as pyproject.toml; no package to build
"$VENV/bin/python" - "$@" <<'PY'
import sys, pathlib
from faster_whisper.utils import download_model
for name in dict.fromkeys(sys.argv[1:]):
    path = pathlib.Path(download_model(name))
    size = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())  # follows HF cache symlinks
    print(f"model {name} ready at {path}: {size / 2**20:.0f} MiB")
PY
echo "done. Jarvis finds $VENV/bin/python by itself; JARVIS_VOICE_PYTHON overrides it"
