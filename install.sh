#!/bin/sh
# Jarvis installer. Installs a release into <prefix>/<version>/, points <prefix>/current at it and links ~/.local/bin/jarvis.
#   curl -fsSL https://github.com/ARostovsky/jarvis/releases/latest/download/install.sh | sh
# Everything runs inside main, called on the last line: a download cut off half way runs nothing.

REPO=ARostovsky/jarvis
MIN_NODE=24
tmp=
stage=

usage() {
  cat <<'USAGE'
Jarvis installer. Options (flags or environment):
  --dry-run          print the steps, write nothing
  JARVIS_VERSION     release to install, e.g. 1.2.3 (default: the latest release)
  JARVIS_PREFIX      install prefix. Default: the prefix the existing ~/.local/bin/jarvis link points into, else ~/.local/lib/jarvis
  --voice | --no-voice, JARVIS_INSTALL_VOICE=yes|no   install voice input (Python packages and a speech model) without asking, or skip it silently.
                     Default: ask on the terminal (/dev/tty); without a terminal, skip. A working <prefix>/voice-venv is kept and not asked about again.
  JARVIS_BASE_URL    where SHA256SUMS and the tarball are fetched from (https:// or file://; for tests and mirrors)
Keeps the new version and the one before it (<prefix>/previous); older versions are removed, unless the server is running.
Voice input is optional and goes to <prefix>/voice-venv; its setup may fail without failing the install. Run 'jarvis voice-setup' to add it later.
Never touches the data dir (~/.local/share/jarvis) or the config dir (~/.config/jarvis). Never uses sudo.
USAGE
}
die() { echo "install.sh: $*" >&2; exit 1; }
say() { echo "jarvis: $*"; }
have() { command -v "$1" >/dev/null 2>&1; }
cleanup() { rm -rf "$tmp" "$stage"; }

fetch() { # fetch <url> <file>
  case $1 in
    file://*) cp "${1#file://}" "$2" ;;
    *) if have curl; then curl -fsSL "$1" -o "$2"; elif have wget; then wget -qO "$2" "$1"; else die "curl or wget is required"; fi ;;
  esac
}
sha() { if have sha256sum; then sha256sum "$1"; else shasum -a 256 "$1"; fi | sed 's/ .*//'; }

# Physical path of $1: relative paths made absolute, repeated and trailing slashes collapsed, symlinks resolved as far as the path exists, the rest appended as is.
phys() {
  p=$1 rest=
  case $p in /*) ;; *) p=$PWD/$p ;; esac
  p=$(printf '%s\n' "$p" | sed 's|//*|/|g; s|\(.\)/$|\1|')
  while [ -n "$p" ] && [ ! -d "$p" ]; do rest=/${p##*/}$rest; p=${p%/*}; done
  pp=$(cd -P "${p:-/}" && pwd -P)
  [ "$pp" != / ] || pp=
  printf '%s\n' "$pp$rest"
}
# Where jarvis keeps its data: XDG_DATA_HOME from the environment, else from the env file jarvis reads (JARVIS_ENV_FILE,
# else <XDG_CONFIG_HOME or ~/.config>/jarvis/env), parsed by node's own parseEnv and never sourced, else the default.
data_home() {
  # Set but empty counts as set, as in jarvis (the env file never overrides a set variable): the default applies.
  if [ -n "${XDG_DATA_HOME+x}" ]; then printf '%s\n' "${XDG_DATA_HOME:-$HOME/.local/share}"; return; fi
  f=${JARVIS_ENV_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/jarvis/env}
  v=
  [ ! -f "$f" ] || v=$(node -e 'try{process.stdout.write(require("util").parseEnv(require("fs").readFileSync(process.argv[1],"utf8")).XDG_DATA_HOME??"")}catch{}' "$f" 2>/dev/null || true)
  printf '%s\n' "${v:-$HOME/.local/share}"
}

# Is $1 equal to, inside or above $2?
related() { case "$1/" in "$2"/*) return 0 ;; esac; case "$2/" in "$1"/*) return 0 ;; esac; return 1; }

main() {
  set -eu
  dry=0
  voice=${JARVIS_INSTALL_VOICE:-}
  for a in "$@"; do
    case $a in
      --dry-run) dry=1 ;;
      --voice) voice=yes ;;
      --no-voice) voice=no ;;
      -h|--help) usage; exit 0 ;;
      *) echo "install.sh: unknown option $a" >&2; exit 2 ;;
    esac
  done

  case $voice in ''|yes|no) ;; *) die "JARVIS_INSTALL_VOICE must be yes or no, got $voice" ;; esac

  # 1. Preflight, before anything is downloaded or written.
  have node || die "Node.js $MIN_NODE or newer is required, but node is not on PATH"
  node_major=$(node -v | sed 's/^v//; s/\..*//')
  case $node_major in
    ''|*[!0-9]*) die "cannot read the Node.js version from: $(node -v)" ;;
  esac
  [ "$node_major" -ge "$MIN_NODE" ] || die "Node.js $MIN_NODE or newer is required, found $(node -v)"
  have git || die "git is required, but is not on PATH"
  have npm || die "npm is required, but is not on PATH"
  have tar || die "tar is required, but is not on PATH"
  have sha256sum || have shasum || die "sha256sum or shasum is required, but neither is on PATH"
  have claude || say "warning: claude is not on PATH. Agents need Claude Code set up; Jarvis falls back to the copy bundled with its SDK"

  [ -n "${HOME:-}" ] || die "HOME is not set"
  case $HOME in /*) ;; *) die "HOME must be an absolute path, got $HOME" ;; esac
  bin_dir=$HOME/.local/bin
  launcher=$bin_dir/jarvis

  # 2. Prefix. An explicit JARVIS_PREFIX wins. Otherwise follow the launcher link, so a re-run finds the install it made.
  old_target=
  [ -L "$launcher" ] && old_target=$(readlink "$launcher")
  prefix=${JARVIS_PREFIX:-}
  if [ -z "$prefix" ]; then
    case $old_target in
      */current/bin/jarvis.mjs) prefix=${old_target%/current/bin/jarvis.mjs} ;;
    esac
  fi
  prefix=${prefix:-$HOME/.local/lib/jarvis}
  case $prefix in
    /*) ;;
    *) if [ -z "${JARVIS_PREFIX:-}" ]; then die "the link $launcher points to the relative path $old_target. Remove the link, or set JARVIS_PREFIX to an absolute path"; fi
       die "JARVIS_PREFIX must be an absolute path, got $prefix" ;;
  esac
  while :; do case $prefix in */) prefix=${prefix%/} ;; *) break ;; esac; done
  case /$prefix/ in */./*|*/../*) die "the prefix $prefix must not contain . or .. components" ;; esac
  # Old versions are pruned inside the prefix, so it must never be, hold or sit in the user's own folders.
  # Checked as written and as physical paths, against the defaults and the XDG locations.
  pprefix=$(phys "${prefix:-/}")
  [ "$prefix" != "$HOME" ] && [ "$pprefix" != "$(phys "$HOME")" ] || die "the prefix cannot be your home folder"
  data=$(data_home)
  for d in "$data/jarvis" "$HOME/.local/share/jarvis" "${XDG_CONFIG_HOME:-$HOME/.config}/jarvis" "$HOME/.config/jarvis"; do
    if related "$pprefix" "$(phys "$d")"; then
      die "the prefix $prefix cannot be, contain or sit inside $d (Jarvis data and settings)"
    fi
  done
  if [ -e "$launcher" ] && [ ! -L "$launcher" ]; then
    die "$launcher exists and is not a link. Remove or move it, then run the installer again"
  fi

  # current and previous are links this script flips; a real folder there is never replaced or pruned.
  for l in current previous; do
    if [ -e "$prefix/$l" ] && [ ! -L "$prefix/$l" ]; then die "$prefix/$l exists and is not a link. Move it away, then run the installer again"; fi
  done

  # 3. Where the release comes from.
  if [ -n "${JARVIS_BASE_URL:-}" ]; then
    base=${JARVIS_BASE_URL%/}
  elif [ -n "${JARVIS_VERSION:-}" ]; then
    base=https://github.com/$REPO/releases/download/v${JARVIS_VERSION#v}
  else
    base=https://github.com/$REPO/releases/latest/download
  fi

  if [ "$dry" = 1 ]; then
    say "dry run: nothing is written"
    echo "  node $(node -v), git, npm: ok"
    echo "  would fetch $base/SHA256SUMS and the jarvis-v<version>.tar.gz it lists"
    echo "  would verify the tarball against its SHA256SUMS line; a mismatch aborts"
    echo "  would unpack to $prefix/<version> and run: npm ci --omit=dev"
    echo "  would point $prefix/current at it, keep the version before it and remove older versions in $prefix"
    [ "$voice" = no ] || echo "  would offer voice input in $prefix/voice-venv unless it already works (optional; a failure does not fail the install)"
    echo "  would link $launcher -> $prefix/current/bin/jarvis.mjs"
    exit 0
  fi

  # 4. Download and verify. Everything lands in a temp dir first; nothing under the prefix changes before the checksum matches.
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/jarvis-install-XXXXXX")
  say "fetching $base"
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || die "cannot fetch $base/SHA256SUMS"
  file=$(sed -n 's/^[0-9a-fA-F]\{64\}  *\*\{0,1\}\(jarvis-v[0-9][0-9A-Za-z.+-]*\.tar\.gz\)$/\1/p' "$tmp/SHA256SUMS" | head -n 1)
  [ -n "$file" ] || die "no jarvis tarball listed in $base/SHA256SUMS"
  version=${file#jarvis-v}
  version=${version%.tar.gz}
  if [ -n "${JARVIS_VERSION:-}" ] && [ "$version" != "${JARVIS_VERSION#v}" ]; then
    die "asked for version ${JARVIS_VERSION#v}, but $base has $version"
  fi
  want=$(sed -n "s/^\([0-9a-fA-F]\{64\}\)  *\*\{0,1\}$(printf '%s' "$file" | sed 's/[.]/\\./g')\$/\1/p" "$tmp/SHA256SUMS" | head -n 1)
  fetch "$base/$file" "$tmp/$file" || die "cannot fetch $base/$file"
  got=$(sha "$tmp/$file")
  [ "$got" = "$want" ] || die "checksum mismatch for $file (expected $want, got $got). Nothing was installed"
  say "checksum ok: $file"

  # 5. Install. Unpack and npm ci in a staging dir on the same filesystem, then move it into place.
  dest=$prefix/$version
  if [ -f "$dest/.installed" ]; then
    say "$version is already installed in $dest"
  else
    mkdir -p "$prefix"
    stage=$(mktemp -d "$prefix/.stage-XXXXXX")
    tar -xzf "$tmp/$file" -C "$stage" --strip-components=1
    [ "$(cat "$stage/VERSION" 2>/dev/null)" = "$version" ] || die "the tarball does not contain version $version"
    # Dependencies are built here, not shipped: the Agent SDK carries a platform-specific binary.
    (cd "$stage" && npm ci --omit=dev --no-audit --no-fund) || die "npm ci failed. Nothing was installed"
    chmod +x "$stage/bin/jarvis.mjs"
    : > "$stage/.installed"
    rm -rf "$dest"
    mv "$stage" "$dest"
    stage=
  fi
  prev=
  [ -L "$prefix/current" ] && prev=$(basename "$(readlink "$prefix/current")")
  ln -sfn "$dest" "$prefix/current"
  # previous = the version current pointed to before; a re-run of the same version leaves it alone.
  [ -z "$prev" ] || [ "$prev" = "$version" ] || [ ! -d "$prefix/$prev" ] || ln -sfn "$prefix/$prev" "$prefix/previous"
  mkdir -p "$bin_dir"
  new_target=$prefix/current/bin/jarvis.mjs
  [ -z "$old_target" ] || [ "$old_target" = "$new_target" ] || say "replacing link to $old_target"
  ln -sfn "$new_target" "$launcher"

  # Each version has its own node_modules, so keep only this one and the one before it. Only finished version dirs go.
  # A running server executes from <prefix>/<version>, not from current: with one running, nothing is removed.
  keep=
  [ -L "$prefix/previous" ] && keep=$(basename "$(readlink "$prefix/previous")")
  pid=$(cat "$(data_home)/jarvis/server.pid" 2>/dev/null || true)
  case $pid in ''|*[!0-9]*) pid= ;; esac
  busy=
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && busy=1
  skipped=
  for d in "$prefix"/[0-9]*.[0-9]*.[0-9]*; do
    [ -d "$d" ] && [ ! -L "$d" ] && [ -f "$d/.installed" ] || continue
    case ${d##*/} in "$version"|"$keep") continue ;; esac
    if [ -n "$busy" ]; then skipped=1; else say "removing old version ${d##*/}"; rm -rf "$d"; fi
  done
  [ -z "$skipped" ] || say "server is running; run 'jarvis restart', then run the installer again to remove old versions"

  # Voice input (optional, the user's choice): the venv lives in the prefix, outside the version dirs, so upgrades and the prune above keep it.
  venv=$prefix/voice-venv
  if "$venv/bin/python" -I -c 'import faster_whisper' >/dev/null 2>&1; then
    say "voice: $venv already works, kept"
  elif [ "$voice" != no ]; then
    # Piped from curl, stdin is this script: ask on the terminal, and only when there is one.
    if [ -z "$voice" ]; then
      if ( : </dev/tty ) 2>/dev/null; then
        printf 'jarvis: Install voice input (downloads Python packages and a speech model, needs python3)? [y/N] ' >/dev/tty
        ans=
        read -r ans </dev/tty || ans=
        case $ans in y|Y|yes|YES|Yes) voice=yes ;; *) voice=no; say "voice: skipped. To add it later run: jarvis voice-setup" ;; esac
      else
        voice=no
        say "voice: not installed (no terminal to ask). To add it later run: jarvis voice-setup"
      fi
    fi
    if [ "$voice" = yes ]; then
      say "voice: setting up $venv (takes a while)"
      if JARVIS_VOICE_VENV=$venv ${JARVIS_VOICE_SETUP_CMD:-bash "$dest/voice/setup.sh"}; then
        say "voice: ready"
      else
        say "warning: voice setup failed (needs bash, python3 with venv, and network). Jarvis works without voice input. To retry run: jarvis voice-setup"
      fi
    fi
  fi

  say "installed $version in $dest"
  say "launcher: $launcher"
  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *) say "warning: $bin_dir is not in your PATH. Add it, e.g. export PATH=\"$bin_dir:\$PATH\"" ;;
  esac
  say "a running server keeps the old version until: jarvis restart"
  say "start with: jarvis"
}

main "$@"
