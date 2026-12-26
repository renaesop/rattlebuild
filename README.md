# [![Rattlebuild](docs/cover.svg)](https://renaesop.github.io/rattlebuild/)

Bundle TypeScript, JSX and CSS for the web with Node.js. The same Wasm compiler also runs in a browser tab. Rattlebuild is in preview.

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

## Run a starter

In a checkout, open the [TypeScript + CSS starter](examples/frontend) and run `npm ci` followed by `npm run dev`. Open the printed local URL and refresh after edits. Run `npm run build` to write a deployable `dist/` including HTML.

For React, run `npm ci` and `npm run build` in the [React 18 + TSX starter](examples/react). It copies the production React files from local npm packages and keeps the 256 KiB compiler input limit in place.

## Performance and compatibility

Median build time in ms for 65 files on this branch. The npm preview dev.84 predates these optimizations. First includes initialization. Warm repeats identical inputs in one process with cache hits. Each CLI invocation starts fresh.

| Host | Engine | First | Warm | Edit 1 file | Edit all files |
| --- | --- | ---: | ---: | ---: | ---: |
| Node.js | esbuild · native | 60.59 | 15.52 | 10.99 | 17.48 |
| Node.js | webpack | 812.20 | 89.71 | 86.43 | 106.25 |
| Node.js | esbuild-wasm | 1,500.17 | 164.74 | 160.55 | 152.99 |
| Node.js | **Rattlebuild** | 410.16 | 17.92 | 16.67 | 178.59 |
| Chromium | esbuild-wasm | 2,078.30 | 412.20 | 382.60 | 388.90 |
| Chromium | **Rattlebuild** | 744.50 | 19.20 | 20.60 | 157.10 |

[Cross-platform checks](benchmark/README.md#platform-builds) produced identical bundles on Linux and macOS (x64 and arm64) and on physical Linux RISC-V hardware.

[Six configurations and reproduction steps](benchmark/README.md) · [Cache and memory](docs/guide.md#build-reuse-and-memory) · [Upstream results](test/upstream/README.md#esbuild-0282-compatibility-update)

Rattlebuild targets esbuild 0.28.2. It passes 16,819 of 16,828 direct checks. Nine differences and additional coverage gaps remain. The full build exceeds the 200 KB gzip release target.

[MIT](LICENSE) · [Releases](https://github.com/renaesop/rattlebuild/releases) · [MoonBit ES module linker](https://github.com/renaesop/rattlebuild/tree/moonbit-esm/moonbit)
