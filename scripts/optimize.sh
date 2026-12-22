#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
result=$(mktemp dist/.rattlebuild.XXXXXXXX)
trap 'rm -f -- "$result"' EXIT
node_modules/.bin/wasm-opt "${1-.tools/raw.wasm}" -Oz --enable-bulk-memory --enable-sign-ext \
  --enable-nontrapping-float-to-int --enable-multivalue --strip-debug -o "$result"
test -s "$result"
chmod 644 "$result"
mv -f "$result" dist/rattlebuild.wasm
