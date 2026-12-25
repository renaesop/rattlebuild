#!/usr/bin/env bash
# Prepare the Linux compiler and its interfaces in an isolated cache.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .tools
cd .tools
commit=3237c1496bb7566637d2bacf51c67d8c984d4e56
if [[ ! -d upstream/.git ]]; then
  git init -q upstream
  git -C upstream remote add origin https://github.com/anthropics/rattle.git
  git -C upstream sparse-checkout set --no-cone '/rattle/library/'
fi
if ! git -C upstream cat-file -e "$commit^{commit}" 2>/dev/null; then
  git -C upstream fetch -q --depth 1 --filter=blob:none origin "$commit"
fi
git -C upstream checkout -q --detach "$commit"

fetch() {
  local file=$1 url=$2 sha=$3
  if [[ ! -f $file ]] || ! echo "$sha  $file" | sha256sum -c --status 2>/dev/null; then
    curl -fsSL --proto '=https' --retry 2 "$url" -o "$file.part"
    echo "$sha  $file.part" | sha256sum -c -
    mv "$file.part" "$file"
  fi
}
fetch compiler.tar.zst \
  https://github.com/CS21B043/rattle-bench/releases/download/rattle-3237c1496/rattle-3237c1496-x86_64-linux.tar.zst \
  05c736b843a8db2713e532f3c047bb35ba4d3f7d05e24341dc5c36dc4b74af8d
tar --zstd -xOf compiler.tar.zst rattle-3237c1496-x86_64-linux/rattle > rattle.new
echo 'f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0  rattle.new' | sha256sum -c -
chmod +x rattle.new
mv rattle.new rattle
# The upstream release URL no longer serves this backend. Verify the
# original release digest before extracting the build-only archive.
backend=../tools/rattle-wasm-v0.1.0-x86_64-linux.tar.gz
echo "f850ab252b619847315a3323addbf1b80893e7372665dde3297132023f85b10e  $backend" | sha256sum -c -
tar -xzf "$backend" --no-same-owner

interface() {
  local name=$1
  shift
  local inputs=()
  for crate in "$@"; do
    inputs+=(--interface "$crate.rti" --codegen-interface "$crate.rtc")
  done
  ./rattle interface --library-crates core,os,access,heap,global,alloc,std \
    --crate-name "$name" --output "$name.rti" --codegen-output "$name.rtc" \
    "${inputs[@]}" "upstream/rattle/library/$name/src/lib.rt"
}
interface core
interface os core
interface access core os
interface global core
interface alloc core global
interface heap core access os
interface std core access alloc global heap os
