#!/usr/bin/env bash
# CNC Studio installer / updater for Mac and Linux.
#   curl -fsSL https://raw.githubusercontent.com/EliMcG/BIGTREETECH-SKR-mini-E3/refs/heads/master/cnc-studio/installer/install.sh | bash
# Needs Node.js 20+ (https://nodejs.org). Projects (~/Documents/CNC Studio) are never touched by updates.
set -euo pipefail
REPO="EliMcG/BIGTREETECH-SKR-mini-E3"
# 'master' once CNC Studio is merged there; the development branch as a fallback
BRANCHES="${CNC_BRANCH:-master claude/cnc-design-cam-app-cyv7jh}"
DEST="${CNC_DEST:-$HOME/.local/share/cnc-studio}"
[ "$(uname)" = "Darwin" ] && DEST="${CNC_DEST:-$HOME/Applications/CNC Studio}"

echo "=== CNC Studio setup ==="
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "Node.js 20 or newer is needed. Install the LTS version from https://nodejs.org and run this again."
  exit 1
fi
echo "Node.js $(node -v) is ready."

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Downloading CNC Studio..."
SRC=""
for BRANCH in $BRANCHES; do
  OUT="$TMP/$RANDOM"; mkdir -p "$OUT"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" 2>/dev/null | tar xz -C "$OUT" 2>/dev/null || continue
  SRC="$(find "$OUT" -maxdepth 2 -type d -name cnc-studio | head -n 1)"
  [ -n "$SRC" ] && [ -f "$SRC/package.json" ] && break
  SRC=""
done
[ -n "$SRC" ] || { echo "Could not download CNC Studio. Check the internet connection."; exit 1; }

echo "Installing to $DEST ..."
mkdir -p "$DEST"
# replace the program files, keep settings / installed parts / old projects
find "$DEST" -mindepth 1 -maxdepth 1 ! -name node_modules ! -name projects ! -name cnc-studio.config.json ! -name .font-cache.json -exec rm -rf {} +
(cd "$SRC" && tar cf - --exclude=./node_modules --exclude=./projects --exclude=./test-output .) | (cd "$DEST" && tar xf -)

cd "$DEST"
# answer questions from the keyboard even when this script itself arrived through a pipe
if (exec </dev/tty) 2>/dev/null; then node installer/setup.mjs "$@" </dev/tty; else node installer/setup.mjs "$@"; fi
