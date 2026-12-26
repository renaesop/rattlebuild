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
| Node.js | esbuild · native | 65.83 | 16.69 | 13.89 | 27.84 | 50,755 | 3,820 |
| Node.js | webpack | 783.00 | 81.52 | 82.04 | 79.90 | 76,137 | 6,407 |
| Node.js | esbuild-wasm | 1,319.19 | 164.75 | 184.35 | 196.51 | 50,755 | 3,820 |
| Node.js | **Rattlebuild** | 604.40 | 15.11 | 29.60 | 443.61 | 50,771 | 3,841 |
| Chromium | esbuild-wasm | 2,176.10 | 403.90 | 387.40 | 412.20 | 51,275 | 3,866 |
| Chromium | **Rattlebuild** | 1,022.00 | 16.10 | 20.80 | 345.80 | 51,291 | 3,886 |

The original Node.js run took 1,675.09 ms on the first build and 1,471.59 ms on repeated builds. The new run took 604.40 ms and 15.11 ms. Repeated builds benefit from cached native passes. The edit-all column provides a separate measure of compilation with changed source. The original run predates the edit workloads.

## Node before and after

This [separate comparison](compare-node.json) alternates the order of the published package and the checkout for five rounds. Each trial starts a fresh Node process and runs the same worker as the six-way benchmark. The results vary between runs, so the speedups below compare only these paired runs.

| Node.js | First ms | Warm ms | Edit 1 ms | Edit all ms |
| --- | ---: | ---: | ---: | ---: |
| npm dev.84 | 1,724.01 | 1,506.53 | 1,474.73 | 1,503.46 |
| This checkout | 779.11 | 18.99 | 24.08 | 529.68 |
| Speedup | 2.21× | 79.33× | 61.24× | 2.84× |

The biggest gain comes from reusing work for unchanged modules. All 65 files change in the final column, so it also shows the benefit of reusing a Wasm instance and reducing compiler work on new inputs. Native esbuild remains faster on changed source in the six-way run.

Run these commands from the project root after installing the benchmark dependencies. The example lockfile supplies the published package. The [comparison script](compare-node.mjs) also accepts a different package directory as an argument.

```sh
npm ci --prefix examples/frontend --ignore-scripts
node benchmark/compare-node.mjs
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


## Why Node spent more time in Wasm

[Baseline probe](profile-dev.84.json) · [Optimized probe](profile.json) · [Probe code](diagnose.mjs)

Run `node benchmark/diagnose.mjs` from the project root. Pass a package directory as the first argument to test another installation, for example `node benchmark/diagnose.mjs examples/frontend/node_modules/rattlebuild` after installing the starter.

The diagnostic run uses the same unminified JS host and Wasm file in Node and Chromium. A constructor proxy counts actual Wasm instances and calls to the compiler's `_start`. The timer starts after the JS import and includes compiler loading on the first call. Each row shows either one first build or the median of the last three identical builds. Constructor time includes Wasm instantiation. Native time includes callbacks from Wasm. The total also includes JS orchestration, file reads, resolution and any runtime pauses. This instrumented run is separate from the headline benchmark.

| Version | Input | Phase | Instances | Calls | Instance ms | Native ms | Total ms |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| dev.84 | Node disk | first | 260 | 260 | 382.63 | 1541.25 | 2322.24 |
| dev.84 | Node disk | repeat | 260 | 260 | 138.15 | 938.51 | 1332.04 |
| dev.84 | Node plugin | first | 260 | 260 | 130.02 | 892.48 | 1266.46 |
| dev.84 | Node plugin | repeat | 260 | 260 | 247.85 | 1405.86 | 1989.89 |
| dev.84 | Chromium plugin | first | 260 | 260 | 123.60 | 898.70 | 1214.60 |
| dev.84 | Chromium plugin | repeat | 260 | 260 | 93.20 | 490.80 | 644.60 |
| branch | Node disk | first | 1 | 196 | 0.27 | 427.70 | 528.07 |
| branch | Node disk | repeat | 0 | 0 | 0.00 | 0.00 | 20.08 |
| branch | Node plugin | first | 1 | 196 | 0.45 | 354.06 | 396.06 |
| branch | Node plugin | repeat | 0 | 0 | 0.00 | 0.00 | 8.28 |
| branch | Chromium plugin | first | 1 | 196 | 5.20 | 730.30 | 911.80 |
| branch | Chromium plugin | repeat | 0 | 0 | 0.00 | 0.00 | 14.90 |

In a separate Node CPU profile of five in-memory builds, garbage collection accounted for 1,242 of 5,486 samples (22.6%). With only instance reuse enabled, the count fell to 33 of 2,844 (1.2%). These are sample shares from a profiling experiment. They vary by machine and do not measure elapsed time. Other hot paths included mapping new Wasm memory pages, string slicing and token comparisons.

The earlier host cached the compiled module, then instantiated it again for each pass. The fixture needed two module passes and two scope passes per file. Switching Node to the same in-memory plugin used by Chromium kept this cost. Engine versions, memory growth and garbage collection all affect the observed gap. The timings do not isolate a specific V8 implementation change.

A build now reuses a private compiler instance. For plain modules the linker can take the declaration inventory directly from its prepared output. The parser stores each token's checked UTF-8 slice once per program. Successful diagnostic-free parser and scope responses can be reused across calls while the engine stays loaded. Full request bytes must match. Filesystem reads, plugin callbacks and final assembly still run every time. See [cache limits and isolation](../docs/guide.md#build-reuse-and-memory).
