#!/bin/bash
# Prepares what the packaged Electron app runs (see "Packaging" in doc/electron.md): for each architecture the npm
# package as `npm pack` makes it, with its production dependencies for macOS on that architecture, in
# electron/build/hooivork-<arch>. electron-builder copies it into the app as Resources/hooivork.
#
#   scripts/stage-app.sh [arm64] [x64]      (default: both)
#
# Run `npm run build` first: the package is dist/ (see "files" in package.json).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$ROOT/electron/build"
ARCHS=("$@")
[ ${#ARCHS[@]} -gt 0 ] || ARCHS=(arm64 x64)

if [ ! -f "$ROOT/dist/server/main.js" ] || [ ! -f "$ROOT/dist/client/index.html" ]; then
  echo "Build Hooivork first: npm run build" >&2
  exit 1
fi

mkdir -p "$BUILD"
rm -f "$BUILD"/hooivork-*.tgz
# --ignore-scripts: prepack would build it all again
TARBALL="$BUILD/$(cd "$ROOT" && npm pack --ignore-scripts --silent --pack-destination "$BUILD")"

for arch in "${ARCHS[@]}"; do
  case "$arch" in
    arm64|x64) ;;
    *) echo "Unknown architecture: $arch (arm64 or x64)" >&2; exit 1 ;;
  esac
  DIR="$BUILD/hooivork-$arch"
  echo "Staging $DIR"
  rm -rf "$DIR"
  mkdir -p "$DIR"
  tar -xzf "$TARBALL" -C "$DIR" --strip-components=1
  cp "$ROOT/package-lock.json" "$DIR/"
  # --os/--cpu pick the optional dependencies with native code for that platform, eg. the Claude Code executable
  # (@anthropic-ai/claude-agent-sdk-darwin-<arch>), also when building on another architecture
  (cd "$DIR" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os=darwin --cpu="$arch")
  CLAUDE="$DIR/node_modules/@anthropic-ai/claude-agent-sdk-darwin-$arch/claude"
  if [ ! -x "$CLAUDE" ]; then
    echo "The Claude Code executable for $arch is missing: $CLAUDE" >&2
    exit 1
  fi
  rm "$DIR/package-lock.json"
done
rm -f "$TARBALL"
