# [![Rattlebuild](docs/cover.svg)](https://renaesop.github.io/rattlebuild/)

One Wasm compiler bundles TypeScript, JSX and CSS on **Windows, macOS and Linux (including RISC-V)**. It also runs in your browser.

[▶ Open Playground](https://renaesop.github.io/rattlebuild/) · [MoonBit ES module linker](moonbit/) · [Full guide](docs/guide.md) · [Benchmarks](benchmark/README.md) · [中文](README.zh-CN.md)

## Build a frontend with Node.js

Run these commands in your project root with Node.js 22 or later. Replace `src/main.ts` with your entry file.

```sh
npm install -D rattlebuild@next
npx rattlebuild src/main.ts --bundle --outdir=dist
```

This writes `dist/main.js`. If your entry imports `./style.css`, it also writes `dist/main.css`. Add these lines to your root HTML file. Omit the first line if you have no CSS.

```html
<link rel="stylesheet" href="./dist/main.css">
<script defer src="./dist/main.js"></script>
```

Prefer a Node.js build script? Save this as `build.mjs` and run `node build.mjs`. The npm package includes the compiler and finds its Wasm file automatically.

```js
import { build } from 'rattlebuild'

await build({ entryPoints: ['src/main.ts'], bundle: true, outdir: 'dist' })
```

Try the [TypeScript + CSS](examples/frontend) or [React + TSX](examples/react) starter. Run `npm ci` and `npm run build` in its directory.

## Build the compiler from source

For development, `npm run setup` uses a pinned third-party prebuilt Rattle compiler and a prebuilt Wasm backend. To avoid both prebuilt components, follow the [official-source bootstrap and local build instructions](docs/guide.md#use-a-locally-bootstrapped-rattle-compiler). After the official Anthropic Rattle bootstrap finishes, `npm run build:local` uses that local compiler and builds the pinned community rattle-wasm backend from source. The local route does not fall back to downloaded compilers.

See the [prebuilt backend's archive provenance and SHA-256](tools/README.md) and the [pinned rattle-wasm source build guide](https://github.com/mikamika06/rattle-wasm/blob/f96a367f10e12a466566d5af5021a575fe243e32/docs/BUILDING.md). The Wasm backend remains unverified. The local-build tests exercise failure paths; they do not certify a complete fresh bootstrap.

## One Wasm file, seven platforms

All seven produced byte-identical output across eight JS and TSX builds and a CSS transform. Times for the [65-file TSX project](benchmark/README.md#platform-builds) are medians of three GitHub Actions trials in milliseconds.

| Platform | First | Repeat | Edit 1 file | Edit all |
| --- | ---: | ---: | ---: | ---: |
| Windows x64 | 447 | 67 | 68 | 233 |
| Windows ARM64 | 387 | 77 | 76 | 219 |
| macOS x64 | 530 | 98 | 69 | 278 |
| macOS ARM64 | 354 | 18 | 30 | 145 |
| Linux x64 | 349 | 23 | 27 | 186 |
| Linux ARM64 | 270 | 24 | 27 | 162 |
| Linux RISC-V (RISE hardware) | 3,123 | 281 | 276 | 1,971 |

Timings include disk output and first-build initialization. Hardware and runner load vary.

<details>
<summary>Node.js and Chromium benchmarks with esbuild and webpack</summary>

Medians in ms for a separate 65-file JS project. Warm builds repeat identical inputs in one process. Each CLI invocation starts fresh.

| Host | Engine | First | Warm | Edit 1 file | Edit all files |
| --- | --- | ---: | ---: | ---: | ---: |
| Node.js | esbuild · native | 60.59 | 15.52 | 10.99 | 17.48 |
| Node.js | webpack | 812.20 | 89.71 | 86.43 | 106.25 |
| Node.js | esbuild-wasm | 1,500.17 | 164.74 | 160.55 | 152.99 |
| Node.js | **Rattlebuild** | 410.16 | 17.92 | 16.67 | 178.59 |
| Chromium | esbuild-wasm | 2,078.30 | 412.20 | 382.60 | 388.90 |
| Chromium | **Rattlebuild** | 744.50 | 19.20 | 20.60 | 157.10 |

[Reproduce the benchmark](benchmark/README.md) · [Cache and memory](docs/guide.md#build-reuse-and-memory)

</details>

These results use the repository build. The npm preview dev.84 predates these optimizations. Rattlebuild passes [16,819 of 16,828 direct esbuild 0.28.2 checks](test/upstream/README.md#esbuild-0282-compatibility-update). The [strict upstream compatibility job](https://github.com/renaesop/rattlebuild/actions/runs/52290084278/job/161711231680) is red: nine executed checks still fail (four Unix bundler, four Wasm CLI and one JS printer), and coverage is incomplete. The separate comparison against the Linux baseline reports zero regressions and 89 fixes; that does not mean full upstream compatibility. The full build exceeds the 200 KB gzip target.

[MIT](LICENSE) · [Releases](https://github.com/renaesop/rattlebuild/releases)
