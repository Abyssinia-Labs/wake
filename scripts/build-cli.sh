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

# One commit has to give one file, wherever it is built: a release is built on
# Linux and tested on a Mac that built it again (.github/workflows/release-mac.yml).
# Bun writes this folder's path into the bundle for a dependency that reads
# __dirname on a branch Wake never takes, so it gets a fixed one.
bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv \
  --define '__dirname="/wake"' --minify "$@" src/cli.ts --outfile "$output"

if [ "$platform" = Darwin ]; then
  # Bun appends the bundle after linking. The original ad hoc signature
  # no longer covers the final executable, even on Macs where it launches.
  bun scripts/sign-mac.ts "$output" dev.wakectl.cli
  if [ "$(uname -s)" = Darwin ]; then
    codesign --verify --strict --verbose=2 "$output"
  fi
fi
