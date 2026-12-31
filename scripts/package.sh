#!/bin/sh
# Builds the release assets into <outdir>: jarvis-v<version>.tar.gz, install.sh and SHA256SUMS.
# Used by the release workflow and by test/server/installer.test.ts, so the tested file is the published file.
# usage: scripts/package.sh <outdir> [version]
# The optional version only renames the tarball and sets its VERSION file (tests use it to fake a second release).
set -eu

out=${1:?usage: scripts/package.sh <outdir> [version]}
mkdir -p "$out"
out=$(cd "$out" && pwd)
cd "$(dirname "$0")/.."
ver=${2:-$(git show HEAD:package.json | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).version")}
name=jarvis-v$ver.tar.gz

stage=$(mktemp -d "${TMPDIR:-/tmp}/jarvis-package-XXXXXX")
trap 'rm -rf "$stage"' EXIT INT TERM

# What a run needs stays in; tests, CI files and big screenshots stay out. The one list of exclusions.
git archive --format=tar --prefix="jarvis-$ver/" HEAD -- . \
  ':(exclude)e2e' ':(exclude)test' ':(exclude).github' ':(exclude)playwright.config.ts' ':(exclude)docs/screenshots' ':(exclude)desktop' |
  tar -x -C "$stage"
printf '%s\n' "$ver" > "$stage/jarvis-$ver/VERSION"

# Same bytes for the same commit: fixed order, owner and mtime (GNU tar; other tars still work, just not byte-stable).
if tar --version 2>/dev/null | grep -q GNU; then
  set -- --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$(git log -1 --format=%ct HEAD)"
else
  set --
fi
tar "$@" -C "$stage" -cf - "jarvis-$ver" | gzip -n > "$out/$name"
git show HEAD:install.sh > "$out/install.sh"

cd "$out"
if command -v sha256sum >/dev/null 2>&1; then sha256sum "$name" install.sh; else shasum -a 256 "$name" install.sh; fi > SHA256SUMS
echo "built $out/$name"
