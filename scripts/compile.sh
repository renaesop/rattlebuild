#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
backend=.tools/rattle-wasm-v0.1.0-x86_64-linux
tools=$PWD/.tools
source_dir=.
entry=src/main.rt
mir=.tools/main.rtm
raw=.tools/raw.wasm
case "${1-full}" in
  full) ;;
  script|css)
    work=$(mktemp -d .tools/transform.XXXXXXXX)
    trap 'rm -rf -- "$work"' EXIT
    mir=$PWD/$work/main.rtm
    raw=$work/raw.wasm
    if [[ $1 == css ]]; then
      entry=src/stylesheet.rt
    else
      # Compile a separate crate without changing the full build's inputs.
      cp -R src "$work/src"
      echo 'pub const PROJECT: bool = false;' > "$work/src/profile.rt"
      # Rattle embeds source paths. Compile relative to the copy so
      # temporary directory names never reach the delivered module.
      source_dir=$work
    fi
    ;;
  *) echo 'Expected full, script or css' >&2; exit 1 ;;
esac
flags=(--library-crates core,os,access,heap,global,alloc,std)
for crate in core os access global alloc heap std; do
  flags+=(--interface "$tools/$crate.rti" --codegen-interface "$tools/$crate.rtc")
done
(cd "$source_dir" && "$tools/rattle" mir "${flags[@]}" --crate-name rattlebuild --output "$mir" "$entry")
"$backend/bin/rattle-wasm" --crate-name rattlebuild --output "$raw" \
  "$backend"/lib/{core,os,access,global,alloc,heap,std}.rtm "$mir"
if [[ $raw != .tools/raw.wasm ]]; then
  node scripts/optimize.mjs "$raw" "$work/output.wasm"
  mv "$work/output.wasm" ".tools/transform-$1.wasm"
fi
