# [![Rattlebuild](docs/cover.svg)](https://renaesop.github.io/rattlebuild/)

One Wasm compiler bundles TypeScript, JSX and CSS on **Windows, macOS and Linux (including RISC-V)**. It also runs in your browser.

[▶ Open Playground](https://renaesop.github.io/rattlebuild/) · [Full guide](docs/guide.md) · [Benchmarks](benchmark/README.md) · [中文](README.zh-CN.md)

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

## One Wasm file, seven platforms

All seven produced byte-identical output across eight JS and TSX builds and a CSS transform. Times for the [65-file TSX project](benchmark/README.md#platform-builds) are medians of three GitHub Actions trials in milliseconds.

| Platform | First | Repeat | Edit 1 file | Edit all |
| --- | ---: | ---: | ---: | ---: |
| Windows x64 | 442 | 66 | 65 | 233 |
| Windows ARM64 | 392 | 79 | 79 | 227 |
| macOS x64 | 551 | 60 | 71 | 330 |
| macOS ARM64 | 192 | 17 | 18 | 109 |
| Linux x64 | 373 | 25 | 28 | 190 |
| Linux ARM64 | 278 | 24 | 29 | 161 |
| Linux RISC-V (RISE hardware) | 2,790 | 231 | 245 | 2,014 |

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

These results use the repository build. The npm preview dev.84 predates these optimizations. Rattlebuild passes [16,819 of 16,828 direct esbuild 0.28.2 checks](test/upstream/README.md#esbuild-0282-compatibility-update). Coverage gaps remain. The full build exceeds the 200 KB gzip target.

[MIT](LICENSE) · [Releases](https://github.com/renaesop/rattlebuild/releases) · [MoonBit ES module linker](https://github.com/renaesop/rattlebuild/tree/moonbit-esm/moonbit)
