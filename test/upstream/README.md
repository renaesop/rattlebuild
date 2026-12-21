# esbuild test corpus

The fixture is a complete Git archive of [esbuild v0.28.2](https://github.com/evanw/esbuild/tree/609683d892977362a0f99026cb74b96263d728a9). It contains all 352 tracked files including scripts, Go tests, snapshots and the original MIT license. The archive does not include optional third-party repositories fetched by some Make targets. The published package and the playground exclude this directory.

- Commit `609683d892977362a0f99026cb74b96263d728a9`
- Git tree `a58e636987c5d8878037e68fb5e71c90329f0bab`
- SHA-256 of the compressed archive `fa870f3d0b8428579f410bdc8f6e61037383c45eaeee718d1e934c9b3a4d2e34`

The archive was produced with `git archive --format=tar HEAD | gzip -n -9` in a clean checkout. Different archivers may generate different headers. Compare extracted files against the pinned Git tree when checking provenance.

## Running the checks

Use an isolated Linux environment with Node.js 22.22.0, Go and tar. The suites create temporary files, launch child processes and execute code from the pinned fixtures. The runner verifies the archive digest before extraction. Run from the Rattlebuild repository root.

```sh
npm run test:upstream
node scripts/compat-summary.mjs
```

The strict command returns a nonzero status while any check fails or coverage is incomplete. Local failure details and pending items are written to `.tools/upstream.json`. Use `--go-literals`, `--js` or `--cli` after `npm run test:upstream --` to diagnose one group. A partial run cannot establish parity.

- The JS API and plugin test tables are loaded in memory. The final call to the upstream installer is replaced with a return of the tables. Original test functions receive the local Rattlebuild module. Assertions and expected values stay intact.
- The CLI adapter uses the original end-to-end test functions with the local executable. Two Wasm CLI tests additionally need an independent native esbuild 0.28.2 executable at `ESBUILD_NATIVE_REFERENCE` to generate comparison output. CI verifies the Linux binary digest. Without it those two checks remain pending. There is no official Wasm dependency.
- A Go standard library AST reader inventories all 34 Go test files and 1,400 top-level test functions. It extracts 3,938 direct comparisons. The runner compares the emitted text byte for byte. For 700 CSS parser checks it also compares the complete expected diagnostic text, including notes and empty logs. The 289 CSS printer checks include 34 ASCII cases and 28 string quoting cases. These comparisons cover individual assertions. Parent Go tests can contain many more assertions, generated inputs and internal compiler checks.
- All parent Go functions, unsupported helper sites and remaining Make targets are recorded separately. They overlap. Never add these counts together as a total, count pending items as passes, or use the number of executed cases as the size of the complete upstream suite. Platform-specific guards and generated tests can change the executed set.

## Checking for regressions

After a full Linux run, use `node scripts/compat-coverage.mjs` to compare the executed IDs with [the Linux baseline](linux-baseline.json). This comparison flags every missing ID and every formerly passing case that now fails. A new pass cannot cancel either change. CI runs the comparison even if the strict command fails. The baseline only records observed results. All assertions and expected values still come from the pinned archive, and every failure still fails the strict job.

## Remaining work

Full compatibility requires adapters for internal Go assertions, complex diagnostics, snapshots, browser and Deno environments, source-map integration tests, decorators, third-party suites and other Make targets. The compiler also needs syntax lowering, live module bindings, cycle handling, plugins and additional APIs. Keep the upstream corpus pristine when expanding coverage. Update its pin, digest, inventory checks and attribution together.

## v0.3.0-dev.0 Linux test run

This run used Node.js 22.22.0 on Linux x64 and the native comparison binary for the two large-output checks. All 6,029 IDs from the initial run executed again. Of those, 778 changed from failing to passing and none regressed. The new adapter coverage added 762 checks, of which 674 passed. Counts describe individual checks executed by the adapters. Unadapted suites are excluded.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer comparisons | 289 | 0 |
| Go CSS parser comparisons | 612 | 88 |
| Go JS, TS and TSX comparisons | 1,767 | 1,182 |
| JS API test tables | 396 | 877 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 347 | 1,123 |
| **Executed** | **3,417** | **3,374** |

The strict command exited with status 1. The inventory still lists 1,400 parent Go test functions, 6,040 unmatched helper calls and 33 Make targets. Those lists overlap.

## v0.2.0 Linux test run

The initial isolated Linux run used Node.js 22.22.0 and the native comparison binary for the two large-output checks. Every row counts executed checks in the indicated adapter. These numbers apply to the pinned version and platform only.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go literal comparisons | 1,259 | 1,917 |
| JS API test tables | 392 | 881 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 308 | 1,162 |
| **Executed** | **1,965** | **4,064** |

The strict command exited with status 1. The unadapted suites are excluded from this table.
