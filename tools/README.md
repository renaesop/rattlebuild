# Linux x86-64 build dependency

The original [rattle-wasm v0.1.0 release](https://github.com/mikamika06/rattle-wasm/releases/download/v0.1.0/rattle-wasm-v0.1.0-x86_64-linux.tar.gz)
became unavailable. This directory preserves the unmodified archive used by the
build before the download stopped working. Its SHA-256 was pinned in
[the original setup script](https://github.com/renaesop/rattlebuild/blob/ab1134f/scripts/toolchain.sh).

- Backend commit `f96a367f10e12a466566d5af5021a575fe243e32`
- Archive SHA-256 `f850ab252b619847315a3323addbf1b80893e7372665dde3297132023f85b10e`
- [Apache 2.0 license](../licenses/rattle-wasm-LICENSE) and [notice](../licenses/rattle-wasm-NOTICE)

The archive includes BUILD-INFO and the original third-party notices.
`npm run setup` checks the digest before extraction. Only use these third-party
binaries in an isolated build environment. The archive is excluded from npm
and GitHub Pages.
