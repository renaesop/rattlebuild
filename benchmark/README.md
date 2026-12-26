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
| Node.js | esbuild · native | 59.52 | 15.38 | 12.53 | 20.18 | 50,755 | 3,820 |
| Node.js | webpack | 792.58 | 88.63 | 86.04 | 106.97 | 76,137 | 6,407 |
| Node.js | esbuild-wasm | 1,345.55 | 173.71 | 157.28 | 214.12 | 50,755 | 3,820 |
| Node.js | **Rattlebuild** | 448.07 | 16.77 | 22.40 | 201.50 | 50,771 | 3,841 |
| Chromium | esbuild-wasm | 2,246.80 | 415.60 | 392.70 | 402.20 | 51,275 | 3,866 |
| Chromium | **Rattlebuild** | 640.40 | 17.00 | 19.80 | 133.50 | 51,291 | 3,886 |

The [earlier six-way run](baseline-dev.84.json) measured the published dev.84 build before instance reuse. The paired runs below isolate the additional changes to the Wasm compiler and linker.

## Node before and after

These are separate runs with a second copy of the package saved before the latest optimizations. **Prior checkout** already shares an instance within a build and caches successful passes. The package versions match, so the JSON identifies both files by SHA-256. Each of five rounds runs native esbuild between the two checkouts, alternating which checkout goes first. Fresh Node processes read the same files. Speedups and ratios use only samples within that comparison. First and edit-all best reflect compiler work. Repeated and single-file builds benefit from internal caches.

### JavaScript

[Raw JS samples](compare-node.json) · [65-file ES2022 workload](workload.mjs)

| Node.js | First ms | Warm ms | Edit 1 ms | Edit all ms |
| --- | ---: | ---: | ---: | ---: |
| Prior checkout | 1,019.50 | 23.67 | 32.01 | 640.49 |
| This checkout | 567.45 | 24.05 | 24.14 | 254.62 |
| Native esbuild | 107.67 | 19.07 | 23.70 | 25.04 |
| Speedup vs prior | 1.80× | 0.98× | 1.33× | 2.52× |
| Prior / native | 9.47× | 1.24× | 1.35× | 25.58× |
| Current / native | 5.27× | 1.26× | 1.02× | 10.17× |

### TypeScript and JSX

[Raw TSX samples](compare-tsx.json) · [Frontend fixture](frontend.mjs)

The 18,318-byte graph imports 63 TSX components and a shared TypeScript JSX factory from a JS entry. It targets ES2019, lowers optional chaining and nullish coalescing, and discards unused exports. The factory returns numeric values for verification. Component rendering in a browser is outside the benchmark.

| Node.js | First ms | Warm ms | Edit 1 ms | Edit all ms |
| --- | ---: | ---: | ---: | ---: |
| Prior checkout | 985.04 | 78.28 | 78.89 | 394.02 |
| This checkout | 826.20 | 71.26 | 85.91 | 345.08 |
| Native esbuild | 94.27 | 22.51 | 22.85 | 17.85 |
| Speedup vs prior | 1.19× | 1.10× | 0.92× | 1.14× |
| Prior / native | 10.45× | 3.48× | 3.45× | 22.07× |
| Current / native | 8.76× | 3.17× | 3.76× | 19.33× |

To repeat, supply a directory with the reference package extracted or checked out. The example lockfile supplies the published dev.84 package for both comparisons. For the same baseline as the tables above, replace the package path with a directory matching the recorded JS and Wasm hashes.

```sh
npm ci --prefix examples/frontend --ignore-scripts
node benchmark/compare-node.mjs examples/frontend/node_modules/rattlebuild
node benchmark/compare-node.mjs examples/frontend/node_modules/rattlebuild tsx
```

## What the numbers measure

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
| Heap allocation calls | 73,522 | 8,870 | 51,463 | 43,591 |
| Reallocation calls | 6,370 | 1,368 | 10,791 | 6,263 |
| Token construction | 113,372 | 33,170 | 49,469 | 49,414 |
| Program parses | 454 | 132 | 769 | 769 |
| Target lowering calls | 130 | 0 | 130 | 130 |
| Printer calls | 260 | 66 | 260 | 260 |
| String equality calls | 8,854,832 | 1,852,836 | 3,073,509 | 2,387,049 |
| Substring searches | 22,341 | 6,003 | 18,919 | 17,512 |
| String slices | 943,798 | 233,638 | 549,591 | 426,438 |

- The lexer reserves bounded token storage. The printer reserves output space and reuses the original spelling of already canonical decimal integers.
- The parser filters repeated substring searches with a bitmap of adjacent bytes. Possible matches still require the full string check.
- Simple JS inputs can reuse the checked parse when the only requested rewrites concern absent syntax. Imports, effects and partially retained exports still require liveness analysis. Scopes and allocated names are checked before emission.
- TSX and older targets have more work. Type erasure, JSX conversion and actual syntax lowering can generate new source that must be checked again. In this test the number of full parses is unchanged. The small differences on warm and single-file builds include normal timing variation.

With the [source toolchain](../docs/guide.md#build-from-source) installed, run `bash scripts/compile.sh` followed by `node benchmark/counters.mjs`. The optional arguments are the checkout directory and its corresponding unoptimized Wasm path. Recompile after switching source revisions.

## Wasm instances and memory

[Published dev.84](profile-dev.84.json) · [Prior checkout](profile-before.json) · [Current checkout](profile.json) · [Probe](diagnose.mjs)

Run `node benchmark/diagnose.mjs` from the root. It accepts another package directory as its first argument. The diagnostic loads the same readable host and Wasm bytes in both runtimes. The constructor proxy counts instances and calls to `_start`. First is one build, warm is the median of samples 3–5, and all is a sixth build with every input changed. Peak is the largest Wasm linear memory observed after a compiler call in that build. It includes reserved memory. A zero indicates no new instance. These probes are separate from the timed runs above.

| Host and version | First instances | First calls | Warm calls | All calls | First peak MiB | All peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Node disk · prior | 1 | 196 | 0 | 196 | 20.50 | 24.00 |
| Node disk · current | 1 | 132 | 0 | 132 | 22.00 | 22.00 |
| Node plugin · prior | 1 | 196 | 0 | 196 | 20.50 | 24.00 |
| Node plugin · current | 1 | 132 | 0 | 132 | 22.00 | 22.00 |
| Chromium plugin · prior | 1 | 196 | 0 | 196 | 20.50 | 24.00 |
| Chromium plugin · current | 1 | 132 | 0 | 132 | 22.00 | 22.00 |

Fewer allocation calls did not reduce the first-build peak on this graph. Wasm linear memory grew to 22 MiB on first build, up from 20.5 MiB. In the all-edited case it fell from 24 MiB to 22 MiB. This measures reserved linear memory, separate from JS heap use and process RSS.

The published dev.84 instantiated the compiler 260 times per build, including with an in-memory loader. The previous optimization reduced that to one private instance per build and added a bounded cache. In the JS fixture, an unchanged build now needs no Wasm calls. File reads, resolution, plugin hooks and final assembly still run on every build. See [cache limits and isolation](../docs/guide.md#build-reuse-and-memory).
