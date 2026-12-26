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

## What the numbers measure

- The generated ES module entry imports 64 functions. Each function mixes an integer with 16 constants. Every module contributes to a checksum calculated independently by the fixture generator. Every output runs and must return that checksum. Execution and validation happen outside the timer.
- All engines generate one unminified browser script targeting ES2022, with source maps disabled. webpack runs in `none` mode with its cache disabled. The test includes its runtime and each compiler's normal wrapper code.
- For Node, inputs live in the same temporary directory. esbuild, esbuild-wasm and Rattlebuild use asynchronous builds with `write: false`. webpack writes to a fresh in-memory filesystem. Each call creates a compiler and closes it. The test harness imports the filesystem adapter before the clock starts for all four tools.
- In Chromium, each trial starts a fresh browser. Both Wasm packages import their minified browser hosts, initialize with `worker: false`, and run the same resolver and loader plugin over in-memory files. A loopback HTTP server sends uncompressed compiler assets with caching disabled. webpack's Node compiler has no equivalent official in-browser Wasm build in this comparison.
- **First build** starts just before the dynamic import of the compiler and ends when bundle text is available. It includes initialization and local asset loading. Node startup, browser launch, page navigation and fixture generation are outside the timer. The system file cache can be warm.
- **Warm build** is another complete build with a loaded engine. No rebuild context or persistent compilation cache is requested. Each of five trials discards two warm-ups after the first build and times five more builds. Results are medians of five first builds and 25 warm builds per configuration. Engines run sequentially and the starting engine rotates.
- Output size measures generated JavaScript in bytes. Compiler delivery size sums the browser host and Wasm file, compressed separately with gzip level 9 or Brotli quality 11. This differs from the repository's release gate, which uses the readable host.
- This is one generated JavaScript graph on one machine. It does not measure incremental editing, production minification, React application throughput, real network latency, or device-specific Wasm compilation. Browser and Node timings use different input paths. Compare tools within each host.

Versions, CPU, resource quota, input bytes, checksum, raw samples, bundle sizes and delivery sizes are in [results.json](results.json). The benchmark dependencies are isolated from the published compiler.
