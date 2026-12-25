#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist
result=$(mktemp dist/.rattlebuild.XXXXXXXX)
trap 'rm -f -- "$result"' EXIT
node scripts/optimize.mjs "${1-.tools/raw.wasm}" "$result" --full
node -e 'if (!WebAssembly.validate(require("node:fs").readFileSync(process.argv[1]))) throw Error("Invalid optimized Wasm")' "$result"
chmod 644 "$result"
mv -f "$result" dist/rattlebuild.wasm
