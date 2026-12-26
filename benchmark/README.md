# Browser and Node.js bundle benchmark

[Recorded results and all timings](results.json) · [Fixture](workload.mjs) · [Runner](run.mjs) · [Node adapter](worker.mjs)

Use Node.js 22 and Chrome or Chromium. From a clean checkout, run these commands at the repository root.

```sh
npm ci --ignore-scripts
npm run build:browser
npm ci --prefix benchmark --ignore-scripts
CHROME_BIN=/usr/bin/chromium npm run bench --prefix benchmark
```

Set `CHROME_BIN` to the local executable. On Linux it defaults to `/usr/bin/chromium`. Append `-- --smoke` to the last command to check one round without overwriting the recorded results. For an updated chart and cover, install the playground dependencies with `npm ci --prefix playground --ignore-scripts` and run `node benchmark/artwork.mjs`. The cover uses Rattlebuild to compile the playground's React landscape.

## Measured results

This source build includes the compiler reuse changes. The package version still matches the [published dev.84 baseline](baseline-dev.84.json). The [raw samples](results.json) identify the measured JS and Wasm files by SHA-256. The run used Node.js v22.22.0, Chromium 156.0.8078.79, Linux x64 and a four-core CPU quota on a Xeon Platinum 8573C.

![First and warm build medians](../docs/benchmark.svg)

| Host | Engine | First ms | Warm ms | Edit 1 ms | Edit all ms | Bundle B | gzip B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node.js | esbuild · native | 60.59 | 15.52 | 10.99 | 17.48 | 50,755 | 3,820 |
| Node.js | webpack | 812.20 | 89.71 | 86.43 | 106.25 | 76,137 | 6,407 |
| Node.js | esbuild-wasm | 1,500.17 | 164.74 | 160.55 | 152.99 | 50,755 | 3,820 |
| Node.js | **Rattlebuild** | 410.16 | 17.92 | 16.67 | 178.59 | 50,771 | 3,841 |
| Chromium | esbuild-wasm | 2,078.30 | 412.20 | 382.60 | 388.90 | 51,275 | 3,866 |
| Chromium | **Rattlebuild** | 744.50 | 19.20 | 20.60 | 157.10 | 51,291 | 3,886 |

The [earlier six-way run](baseline-dev.84.json) measured the published dev.84 build before instance reuse. The paired runs below isolate the additional changes to the Wasm compiler and linker.

## Platform builds

[GitHub Actions](https://github.com/renaesop/rattlebuild/actions/runs/51941008399) ran the same Wasm file and Node host on five OS and CPU combinations, with a separate QEMU check for Linux riscv64. Each platform built and executed both 65-file projects. The compiler files, all eight bundles and the CSS transform matched across the matrix by SHA-256. Each platform also rejected a source over 256 KiB.

| TSX build | Node | First ms | Repeat ms | Edit 1 ms | Edit all ms |
| --- | --- | ---: | ---: | ---: | ---: |
| [Linux x64 (native)](https://github.com/renaesop/rattlebuild/actions/runs/51941008399/job/160591328242) | v22.22.0 | 254.18 | 13.32 | 16.99 | 114.36 |
| [Linux arm64 (native)](https://github.com/renaesop/rattlebuild/actions/runs/51941008399/job/160591328248) | v22.22.0 | 264.06 | 22.61 | 24.94 | 154.62 |
| [macOS x64 (native)](https://github.com/renaesop/rattlebuild/actions/runs/51941008399/job/160591328265) | v22.22.0 | 1,232.85 | 85.01 | 85.28 | 968.22 |
| [macOS arm64 (native)](https://github.com/renaesop/rattlebuild/actions/runs/51941008399/job/160591328277) | v22.22.0 | 292.49 | 40.11 | 26.47 | 167.95 |
| [Linux riscv64 (QEMU 10.0.13)](https://github.com/renaesop/rattlebuild/actions/runs/51941008399/job/160591328240) | v20.19.2 | 9,795.94 | 434.40 | 413.95 | 4,333.61 |
| [Linux riscv64 (RISE native)](https://github.com/renaesop/rattlebuild/actions/runs/51941008399/job/160591882122) | v22.23.5 | 3,343.86 | 278.99 | 363.61 | 2,095.34 |

These are single CI observations, including disk output. The RISE Linux runner reported four logical CPUs. Runner load, CPUs and Node versions vary. QEMU timings include CPU emulation. [Data](platforms.json) lists each job’s timings in output order, TSX then JS. The JS graph runs in the same process after TSX. The bundle hashes in the data file come from a local reference and match the prefixes printed in CI. The [comparison script](compare-platforms.mjs) checks full hashes between runners.

Run `npm run test:platform` with Node on the target machine. On x64 Debian or Ubuntu, `npm run test:riscv64` uses pinned Debian packages and QEMU in a temporary directory. On Linux riscv64 it uses the local Node binary. These checks build frontend projects with the shipped compiler. [Rebuilding the compiler from source](../docs/guide.md#build-from-source) currently requires Linux x64 with AVX2.

The [RISE](https://github.com/riseproject-dev/riscv-runner) hardware job uses `ubuntu-24.04-riscv` for pushes to `main` or `verify/platform-*` in the upstream repository. It is excluded from pull requests. Set the Actions variable `RISE_RISCV64=false` to pause automatic hardware runs, or select `native_riscv` on a manual CI run.

## Node before and after

These are separate runs with a second copy of the package saved before the latest optimizations. [Prior checkout](https://github.com/renaesop/rattlebuild/commit/1eaae0261e406a7140d4656b39f94fb28483a0fc) already shares an instance within a build and caches successful passes. The package versions match, so the JSON identifies both files by SHA-256. Each of 15 rounds runs native esbuild between the two checkouts, alternating which checkout goes first. Fresh Node processes read the same files. Speedups and ratios use only samples within that comparison. First and edit-all best reflect compiler work. Repeated and single-file builds benefit from internal caches.

### JavaScript

[Raw JS samples](compare-node.json) · [65-file ES2022 workload](workload.mjs)

| Node.js | First ms | Warm ms | Edit 1 ms | Edit all ms |
| --- | ---: | ---: | ---: | ---: |
| Prior checkout | 576.97 | 25.23 | 26.86 | 288.99 |
| This checkout | 501.83 | 22.69 | 29.20 | 278.47 |
| Native esbuild | 83.03 | 20.08 | 22.17 | 20.11 |
| Speedup vs prior | 1.15× | 1.11× | 0.92× | 1.04× |
| Prior / native | 6.95× | 1.26× | 1.21× | 14.37× |
| Current / native | 6.04× | 1.13× | 1.32× | 13.85× |

The JS single-file median rose from 26.86 to 29.20 ms (+8.7%). Both sets of samples vary across rounds.

### TypeScript and JSX

[Raw TSX samples](compare-tsx.json) · [Frontend fixture](frontend.mjs)

The 18,318-byte graph imports 63 TSX components and a shared TypeScript JSX factory from a JS entry. It targets ES2019, lowers optional chaining and nullish coalescing, and discards unused exports. The factory returns numeric values for verification. Component rendering in a browser is outside the benchmark.

| Node.js | First ms | Warm ms | Edit 1 ms | Edit all ms |
| --- | ---: | ---: | ---: | ---: |
| Prior checkout | 643.97 | 68.27 | 61.25 | 336.09 |
| This checkout | 538.51 | 23.84 | 34.35 | 260.67 |
| Native esbuild | 70.24 | 17.72 | 21.31 | 15.84 |
| Speedup vs prior | 1.20× | 2.86× | 1.78× | 1.29× |
| Prior / native | 9.17× | 3.85× | 2.87× | 21.22× |
| Current / native | 7.67× | 1.35× | 1.61× | 16.46× |

To repeat, supply a directory with the reference package extracted or checked out. The example lockfile supplies the published dev.84 package for both comparisons. For the same baseline as the tables above, replace the package path with a directory matching the recorded JS and Wasm hashes.

```sh
npm ci --prefix examples/frontend --ignore-scripts
node benchmark/compare-node.mjs examples/frontend/node_modules/rattlebuild
node benchmark/compare-node.mjs examples/frontend/node_modules/rattlebuild tsx
```

## How the six-way benchmark works

- The generated ES module entry imports 64 functions. Each function mixes an integer with 16 constants. Every module contributes to a checksum calculated independently by the fixture generator. Every output runs and must return that checksum. Execution and validation happen outside the timer.
- All engines generate one unminified browser script targeting ES2022, with source maps disabled. webpack runs in `none` mode with its cache disabled. The test includes its runtime and each compiler's normal wrapper code.
- For Node, inputs live in the same temporary directory. esbuild, esbuild-wasm and Rattlebuild use asynchronous builds with `write: false`. webpack writes to a fresh in-memory filesystem. Each webpack build creates a compiler and closes it. The test harness imports the filesystem adapter before the clock starts for all four tools.
- In Chromium, each trial starts a fresh browser. Both Wasm packages import their minified browser hosts, initialize with `worker: false`, and run the same resolver and loader plugin over in-memory files. A loopback HTTP server sends uncompressed compiler assets with caching disabled. webpack's Node compiler has no equivalent official in-browser Wasm build in this comparison.
- **First build** starts just before the dynamic import of the compiler and ends when bundle text is available. It includes initialization and local asset loading. Node startup, browser launch, page navigation and fixture generation are outside the timer. The system file cache can be warm.
- **Warm build** is another complete build with a loaded engine. Each call uses the normal build API. The engine can use its own in-process caches, including Rattlebuild’s parser and linker cache. Running the CLI in a new process loses that cache. Each of five trials discards two warm-ups after the first build and times five more builds. Results are medians of five first builds and 25 warm builds per configuration. Engines run sequentially and the starting engine rotates.
- **Edit 1** changes the constants in one imported module. **Edit all** changes all 64 functions and the entry. Each happens once per trial after the identical builds, with a distinct checksum. The medians use five samples apiece. Writing the fixture files is outside the timer. All 300 generated bundles must execute correctly.
- Output size measures generated JavaScript in bytes. Compiler delivery size sums the browser host and Wasm file, compressed separately with gzip level 9 or Brotli quality 11. This differs from the repository's release gate, which uses the readable host.
- This is one generated JavaScript graph on one machine. It does not measure watch mode, context-based incremental rebuilds, production minification, React application throughput, real network latency, or device-specific Wasm compilation. Browser and Node timings use different input paths. Compare tools within each host.

Versions, CPU, resource quota, input bytes, checksum, raw samples, bundle sizes and delivery sizes are in [results.json](results.json). The benchmark dependencies are isolated from the published compiler.

## Where the compiler saved work

[Previous counts](counters-before.json) · [Current counts](counters.json) · [Counter implementation](counters.mjs)

The following first-build counts come from adding counters to selected functions in an in-memory copy of each named Wasm file, before Binaryen inlining. Each field counts calls to one specific function. These counts do not measure allocated bytes or elapsed time. Both builds execute the generated bundles and verify the checksums. The shipped compiler contains no counters.

| Function | JS prior | JS current | TSX prior | TSX current |
| --- | ---: | ---: | ---: | ---: |
| Heap allocation calls | 8,870 | 8,419 | 43,591 | 27,540 |
| Reallocation calls | 1,368 | 1,368 | 6,263 | 4,934 |
| Token construction | 33,170 | 33,170 | 49,414 | 37,717 |
| Program parses | 132 | 132 | 769 | 514 |
| ↳ Source | 66 | 66 | 130 | 66 |
| ↳ Generated JS | 0 | 0 | 256 | 256 |
| ↳ Block functions (Annex B) | 0 | 0 | 128 | 0 |
| ↳ Linker scopes | 66 | 66 | 255 | 192 |
| Target lowering calls | 0 | 0 | 130 | 130 |
| Printer calls | 66 | 66 | 260 | 260 |
| String equality calls | 1,852,836 | 1,833,700 | 2,387,049 | 1,665,655 |
| Substring searches | 6,003 | 6,003 | 17,512 | 14,077 |
| String slices | 233,638 | 233,764 | 426,438 | 311,473 |

The TSX graph now takes 514 parses on the first build or after changing all files, down from 769. Discovery and tree shaking can share a parsed module when the requested exports and imports match. The compiler still checks the entire module for diagnostics. It skips the Annex B pass where it cannot apply and reuses successful scope rewrites. The bounded cache cuts repeat parses from 125 to zero and single-edit parses from 135 to seven.

The largest remaining source of repeated work is checking the JavaScript generated by lowering. That still accounts for 256 of 514 parses. The JS fixture targets ES2022 and avoids this work.

With the [source toolchain](../docs/guide.md#build-from-source) installed, run `bash scripts/compile.sh` followed by `node benchmark/counters.mjs`. The optional arguments are the checkout directory and its corresponding unoptimized Wasm path. Recompile after switching source revisions.

## Wasm instances and memory

[Published dev.84](profile-dev.84.json) · [Prior checkout](profile-before.json) · [Current checkout](profile.json) · [Probe](diagnose.mjs)

Run `node benchmark/diagnose.mjs` from the root, optionally passing a package directory. On the JS fixture both checkouts used one private instance, 132 calls to `_start` and 22 MiB of peak linear memory on the first and all-edited builds. This held for Node disk, Node plugin and Chromium plugin runs. Linear memory includes reserved space and excludes the JS heap. Unchanged builds needed zero Wasm calls. File reads, resolution, plugins and final assembly still ran. See [cache limits and isolation](../docs/guide.md#build-reuse-and-memory).
