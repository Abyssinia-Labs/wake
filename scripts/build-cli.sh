#!/bin/sh
# Used by local builds, CI and the release matrix. With no arguments Bun
# chooses the host architecture. Cross-builds name both target and output.
set -eu

case "$#" in
  0)
    output=dist/wakectl
    platform=$(uname -s)
    ;;
  2)
    output=$2
    case "$1" in
      bun-darwin-*) platform=Darwin ;;
      bun-linux-*) platform=Linux ;;
      *) echo "Unsupported target: $1" >&2; exit 1 ;;
    esac
    set -- "--target=$1"
    ;;
  *) echo "Usage: bun run build [target output]" >&2; exit 1 ;;
esac

if [ "$platform" = Darwin ] && [ "$(uname -s)" != Darwin ]; then
  echo "Build macOS executables on a Mac so the finished file can be signed." >&2
  exit 1
fi

bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv \
  --minify "$@" src/cli.ts --outfile "$output"

if [ "$platform" = Darwin ]; then
  # Bun appends the bundle after linking. The original ad hoc signature
  # no longer covers the final executable, even on Macs where it launches.
  codesign --force --sign - --identifier dev.wakectl.cli "$output"
  codesign --verify --strict --verbose=2 "$output"
fi
