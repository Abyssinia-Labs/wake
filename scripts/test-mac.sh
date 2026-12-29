#!/bin/sh
# Whether a Mac takes both Mac executables: `sh scripts/test-mac.sh VERSION ARM64 X64`.
# A successful local launch alone missed the invalid 0.7.1 signature, so
# codesign judges both, and the one this Mac can run is run from a copy.
set -eu

if [ "$#" -ne 3 ]; then
  echo "Usage: sh scripts/test-mac.sh VERSION ARM64 X64" >&2
  exit 1
fi
version=$1 arm64=$2 x64=$3

lipo "$arm64" -verify_arch arm64
lipo "$x64" -verify_arch x86_64
codesign --verify --strict --verbose=2 "$arm64"
codesign --verify --strict --verbose=2 "$x64"

copy=$(mktemp -d)
trap 'rm -rf "$copy"' EXIT
cp "$arm64" "$copy/wakectl"
chmod +x "$copy/wakectl"
codesign --verify --strict --verbose=2 "$copy/wakectl"
said=$("$copy/wakectl" --version)
if [ "$said" != "$version" ]; then
  echo "wakectl says $said, and this release is $version" >&2
  exit 1
fi
"$copy/wakectl" help > /dev/null
echo "$version runs on $(uname -srm)"
