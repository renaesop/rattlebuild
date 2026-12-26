#!/usr/bin/env bash
# Reproduce the Linux riscv64 build on an x86-64 Debian/Ubuntu machine.
# Packages are from Debian 13 main, pinned against its signed release.
# Extract only. No install scripts, binfmt registration or root permissions.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(uname -sm) == 'Linux riscv64' ]]; then
  exec node benchmark/platform.mjs linux-riscv64
fi
if [[ $(uname -sm) != 'Linux x86_64' ]]; then
  echo 'Use Linux x64 for QEMU, or run npm run test:platform on the target host.' >&2
  exit 1
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/root" "$work/host"
while read -r digest path; do
  file="$work/${path##*/}"
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 180 \
    "https://deb.debian.org/debian/$path" -o "$file"
  echo "$digest  $file" | sha256sum --check --status
  if [[ $path == */qemu-user_*_amd64.deb ]]; then
    dpkg-deb -x "$file" "$work/host"
  else
    dpkg-deb -x "$file" "$work/root"
  fi
done < scripts/riscv64.sha256
ln -s usr/lib "$work/root/lib"
qemu="$work/host/usr/bin/qemu-riscv64"
export RATTLEBUILD_EMULATOR="$("$qemu" --version | head -1)"
"$qemu" -L "$work/root" "$work/root/usr/bin/node" benchmark/platform.mjs linux-riscv64
