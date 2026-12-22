#!/usr/bin/env bash
# Use the output of the official bootstrap and compile the Wasm backend locally.
set -euo pipefail
cd "$(dirname "$0")/.."

die() { echo "build:local: $*" >&2; exit 1; }
[[ $# == 2 ]] || die "usage: npm run build:local -- RATTLE_TREE RATTLE_WASM_REPO"
TREE=$(cd -- "$1" && pwd -P) || die "cannot open the Rattle source tree"
backend=$(cd -- "$2" && pwd -P) || die "cannot open the rattle-wasm repository"
export TREE STAGE="$TREE/build/stage5" RATTLE="$TREE/build/rattle"
export GIT_NO_LAZY_FETCH=1 GIT_NO_REPLACE_OBJECTS=1
upstream=3237c1496bb7566637d2bacf51c67d8c984d4e56
wasm=f96a367f10e12a466566d5af5021a575fe243e32

[[ -x $RATTLE && -d $TREE/library && -d $STAGE ]] ||
  die "run the official bootstrap.sh first (need build/rattle and build/stage5)"
[[ $(git -C "$TREE" rev-parse --verify HEAD) == "$upstream" ]] ||
  die "expected anthropics/rattle at $upstream"
[[ $(git -C "$backend" rev-parse --verify HEAD) == "$wasm" ]] ||
  die "expected mikamika06/rattle-wasm at $wasm"
cmp -s "$RATTLE" "$STAGE/rattle" || die "build/rattle does not match build/stage5/rattle"
git -C "$TREE" diff --quiet HEAD -- library compiler || die "expected clean library and compiler sources"

# Use the pinned backend sources. Never reuse a downloaded tool, interface
# or MIR file from setup, even if this checkout was built that way before.
mkdir -p .tools
work=$(mktemp -d "$PWD/.tools/local-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
git -C "$backend" archive "$wasm" scripts src | tar -xf - -C "$work"
bash "$work/scripts/build-with-rattle.sh" "$work/out"
bash "$work/scripts/mir.sh" "$work/lib" library
bash "$work/scripts/mir.sh" "$work/lib" rattlebuild src/main.rt
"$work/out/rattle-wasm" --crate-name rattlebuild --output "$work/raw.wasm" \
  "$work"/lib/{core,os,access,global,alloc,heap,std,rattlebuild}.rtm
bash scripts/optimize.sh "$work/raw.wasm"
