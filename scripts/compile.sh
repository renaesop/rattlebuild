#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
backend=.tools/rattle-wasm-v0.1.0-x86_64-linux
flags=(--library-crates core,os,access,heap,global,alloc,std)
for crate in core os access global alloc heap std; do
  flags+=(--interface ".tools/$crate.rti" --codegen-interface ".tools/$crate.rtc")
done
mkdir -p dist
.tools/rattle mir "${flags[@]}" --crate-name rattlebuild --output .tools/main.rtm src/main.rt
"$backend/bin/rattle-wasm" --crate-name rattlebuild --output .tools/raw.wasm \
  "$backend"/lib/{core,os,access,global,alloc,heap,std}.rtm .tools/main.rtm
