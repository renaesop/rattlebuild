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

- The JS API and plugin test tables are loaded in memory. The final call to the upstream installer is replaced with a return of the tables. Original test functions receive the local Rattlebuild module. Assertions and expected values stay intact. Cases using contexts, explicit promise waits or child processes run in isolated children. The runner requires a success message and clean exit before the deadline. Premature exits and timeouts count as failures.
- The CLI adapter uses the original end-to-end test functions with the local executable. Each runs in a separate child process and temporary directory. A passing result requires both the upstream success value and a clean exit. An unhandled rejection, timeout or early exit fails that test without terminating the other cases. Two Wasm CLI tests additionally need an independent native esbuild 0.28.2 executable at `ESBUILD_NATIVE_REFERENCE` to generate comparison output. CI verifies the Linux binary digest. Without it those two checks remain pending. There is no official Wasm dependency.
- A Go standard library AST reader inventories all 34 Go test files and 1,400 top-level test functions. It extracts 9,615 direct comparisons. For 7,932 output comparisons the runner compares emitted text byte for byte. For 1,331 CSS parser checks it also compares the complete expected diagnostic text, including notes and empty logs. The 289 CSS printer checks include 34 ASCII cases and 28 string quoting cases. These comparisons cover individual assertions. Parent Go tests can contain many more assertions, generated inputs and internal compiler checks.
- Two assignment-semantics adapters enable `useDefineForClassFields: false` for 64 original TypeScript comparisons. One also specifies a JS target. For 17 more CSS comparisons the expected log is a local string binding. The reader only accepts direct, unconditional calls after a single declaration with no mutations or unrelated uses.
- The target adapters add 457 printed outputs and 53 diagnostic checks. The Go reader takes the version number, input and expected literal from the original call. Target comparisons retain all whitespace, ASCII and syntax options, including references to helpers.
- Syntax minification adds 2,038 outputs and 892 paired normal outputs. Each `expectPrintedNormalAndMangle` call gets independent `:normal` and `:mangle` IDs. The JS parser helpers enable syntax optimization with a normal printer. The printer helpers also enable shorter literal spellings. CSS checks compare both code and the full diagnostic log. The original strings remain in the Go tests.
- The JSX parser helper has two independent expected strings. The runner checks each, using `:preserve` and `:transform` on the same source location. The JSX printer assertions select preservation, including compact and ASCII modes. Automatic runtime tests read literal configuration values from the original Go AST. The adapter maps the upstream option that omits runtime imports to `jsxRuntimeImports: false`. Dynamic and conditional configurations remain pending.
- For the 290 lexer assertions, `scanFirst` stops after the first token. The runner checks complete diagnostic text, or the token kind and original value with an empty diagnostic stream. The reader converts expected Go numeric constants to float64 independently and keeps BigInt and identifier spellings as strings. The string tests include 60 values and 21 exact diagnostic checks. Two lone UTF-16 surrogates are stored as numeric code units to avoid lossy JSON conversion of the original WTF-8 bytes.
- The remaining 1,393 checks compare the diagnostic stream expected by `expectParseError`, `expectParseErrorJSX`, `expectParseErrorTS`, `expectParseErrorTSX`, `expectParseErrorJSXAutomatic` and target-specific variants. The upstream helper checks log text, including 241 cases with an empty expected log. The adapter formats a compiler syntax error with the default input label and error severity. A different error message or an unrelated runtime exception fails the check. These assertions do not validate printed output.
- All parent Go functions, unsupported helper sites and remaining Make targets are recorded separately. They overlap. Never add these counts together as a total, count pending items as passes, or use the number of executed cases as the size of the complete upstream suite. Platform-specific guards and generated tests can change the executed set.

## Checking for regressions

After a full Linux run, use `node scripts/compat-coverage.mjs` to compare the executed IDs with [the Linux baseline](linux-baseline.json). This comparison flags every missing ID and every formerly passing case that now fails. A new pass cannot cancel either change. CI runs the comparison even if the strict command fails. The baseline only records observed results. All assertions and expected values still come from the pinned archive, and every failure still fails the strict job.

## Remaining work

Full compatibility requires adapters for internal Go assertions, complex diagnostics, snapshots, browser and Deno environments, source-map integration tests, decorators, third-party suites and other Make targets. The compiler also needs syntax lowering, live module bindings, cycle handling, plugins and additional APIs. Keep the upstream corpus pristine when expanding coverage. Update its pin, digest, inventory checks and attribution together.

## v0.3.0-dev.9 Linux test run

Linux x64 with Node.js 22.22.0 executed 12,468 checks. All 12,468 previously tracked IDs ran again. Of these, 218 changed from failing to passing. No previous pass regressed. This version adds scoped constant substitution, switch simplification, conditional constructor initializers, animation names, diagnostic rendering and metafile reports.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer and parser comparisons | 1,001 | 1 |
| Go CSS syntax minification | 591 | 27 |
| Go JS lexer comparisons | 289 | 1 |
| Go JS, TS and TSX output comparisons including paired normal and ASCII outputs | 3,317 | 578 |
| Go JS, TS and JSX syntax minification | 942 | 478 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 903 | 431 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| Go JS and TS target output and diagnostic comparisons | 100 | 410 |
| Go TS assignment semantics | 54 | 10 |
| JS API test tables | 1,057 | 216 |
| Plugin test tables | 90 | 7 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 1,058 | 412 |
| **Executed** | **9,890** | **2,578** |

The strict runner exited with status 1. The 1,400 parent Go functions, 1,442 unmapped helper calls and 33 Make targets still overlap. Failures include differences in generated helpers and formatting, unsupported syntax, incomplete module linking and missing APIs. The original archive, adapter selections and outstanding coverage inventory are unchanged.

## v0.3.0-dev.8 Linux test run

Linux x64 with Node.js 22.22.0 executed 12,468 checks. All 12,468 previously tracked IDs ran again. Of these, 393 changed from failing to passing. No previous pass regressed. The CLI now uses the same module request records and package resolution as the JavaScript file API.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer and parser comparisons | 1,001 | 1 |
| Go CSS syntax minification | 591 | 27 |
| Go JS lexer comparisons | 289 | 1 |
| Go JS, TS and TSX output comparisons including paired normal and ASCII outputs | 3,198 | 697 |
| Go JS, TS and JSX syntax minification | 901 | 519 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 900 | 434 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| Go JS and TS target output and diagnostic comparisons | 94 | 416 |
| Go TS assignment semantics | 48 | 16 |
| JS API test tables | 1,038 | 235 |
| Plugin test tables | 90 | 7 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 1,034 | 436 |
| **Executed** | **9,672** | **2,796** |

The strict runner exited with status 1. The 1,400 parent Go functions, 1,442 unmapped helper calls and 33 Make targets still overlap. Failures include differences in generated helpers and formatting, unsupported syntax, incomplete module linking and missing APIs. The original archive, adapter selections and outstanding coverage inventory are unchanged.

## v0.3.0-dev.7 Linux test run

Linux x64 with Node.js 22.22.0 executed 12,468 checks. All 12,468 previously tracked IDs ran again. Of these, 143 changed from failing to passing. No previous pass regressed. The file and plugin builds use Rattle request records and JavaScript host callbacks.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer and parser comparisons | 1,001 | 1 |
| Go CSS syntax minification | 591 | 27 |
| Go JS lexer comparisons | 289 | 1 |
| Go JS, TS and TSX output comparisons including paired normal and ASCII outputs | 3,173 | 722 |
| Go JS, TS and JSX syntax minification | 832 | 588 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 809 | 525 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| Go JS and TS target output and diagnostic comparisons | 94 | 416 |
| Go TS assignment semantics | 48 | 16 |
| JS API test tables | 1,019 | 254 |
| Plugin test tables | 90 | 7 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 845 | 625 |
| **Executed** | **9,279** | **3,189** |

The strict runner exited with status 1. The 1,400 parent Go functions, 1,442 unmapped helper calls and 33 Make targets still overlap. Failures include differences in generated helpers and formatting, unsupported syntax, incomplete module linking and missing APIs. The JS runner additionally isolates tests with contexts, explicit promise waits or child processes.

## v0.3.0-dev.6 Linux test run

Linux x64 with Node.js 22.22.0 executed 12,468 checks. All 12,387 previously tracked IDs ran again. Of these, 641 changed from failing to passing. No previous pass regressed. The 64 newly connected TS class field comparisons and 17 CSS diagnostic comparisons contributed 65 passes and 16 failures.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer and parser comparisons | 1,001 | 1 |
| Go CSS syntax minification | 591 | 27 |
| Go JS lexer comparisons | 289 | 1 |
| Go JS, TS and TSX output comparisons including paired normal and ASCII outputs | 3,173 | 722 |
| Go JS, TS and JSX syntax minification | 832 | 588 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 809 | 525 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| Go JS and TS target output and diagnostic comparisons | 94 | 416 |
| Go TS assignment semantics | 48 | 16 |
| JS API test tables | 966 | 307 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 845 | 625 |
| **Executed** | **9,136** | **3,332** |

The strict runner exited with status 1. The 1,400 parent Go functions, 1,442 unmapped helper calls and 33 Make targets still overlap. Failures include differences in generated helpers and formatting, unsupported syntax, incomplete module linking and missing APIs. The CLI test adapter now checks a clean child exit for each end-to-end test.

## v0.3.0-dev.5 Linux test run

Linux x64 with Node.js 22.22.0 executed 12,387 checks. All 11,877 previously tracked IDs ran again. Of these, 813 changed from failing to passing. No previous pass regressed. The 510 newly connected target comparisons contributed 91 passes and 419 failures.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer and parser comparisons | 988 | 1 |
| Go CSS syntax minification | 455 | 159 |
| Go JS lexer comparisons | 289 | 1 |
| Go JS, TS and TSX output comparisons including paired normal and ASCII outputs | 3,081 | 814 |
| Go JS, TS and JSX syntax minification | 644 | 776 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 785 | 549 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| Go JS and TS target output and diagnostic comparisons | 91 | 419 |
| JS API test tables | 924 | 349 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 685 | 785 |
| **Executed** | **8,430** | **3,957** |

The strict runner exited with status 1. The 1,400 parent Go functions, 1,523 unmapped helper calls and 33 Make targets still overlap. Native target passes cover a subset of ES2015 and later output. Many output comparisons still differ in helper selection and formatting. ES5, decorators and parts of scoped lowering remain open.

## v0.3.0-dev.4 Linux test run

Linux x64 with Node.js 22.22.0 executed 11,877 checks. All 11,742 previously tracked IDs ran again. Of these, 521 changed from failing to passing. No previous pass regressed. All 135 new comparisons passed, covering 81 lexer checks and 54 JavaScript ASCII output checks.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer and parser comparisons | 988 | 1 |
| Go CSS syntax minification | 455 | 159 |
| Go JS lexer comparisons | 289 | 1 |
| Go JS, TS and TSX output comparisons including paired normal and ASCII outputs | 3,055 | 840 |
| Go JS, TS and JSX syntax minification | 644 | 776 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 778 | 556 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| JS API test tables | 407 | 866 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 422 | 1,048 |
| **Executed** | **7,526** | **4,351** |

The strict runner exited with status 1. The 1,400 parent Go functions, 2,033 unmapped helper calls and 33 Make targets still overlap. Among the mapped cases, all 82 using declaration checks and 66 calc syntax checks passed. Five inline script checks for tagged templates remain unresolved. Rewriting a tagged template can change its raw value.

## v0.3.0-dev.3 Linux test run

Linux x64 with Node.js 22.22.0 executed all 8,816 previously tracked checks. The CLI passed 68 formerly failing end-to-end tests. No previous pass regressed. Of the 2,926 new Go comparisons, 1,712 passed. The baseline now records 11,742 individual results.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer and parser comparisons | 988 | 1 |
| Go CSS syntax minification | 415 | 199 |
| Go JS lexer comparisons | 208 | 1 |
| Go JS, TS and TSX output comparisons including paired normal outputs | 2,858 | 983 |
| Go JS, TS and JSX syntax minification | 629 | 791 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 456 | 878 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| JS API test tables | 406 | 867 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 422 | 1,048 |
| **Executed** | **6,870** | **4,872** |

The strict runner exited with status 1. The 1,400 parent Go functions, 2,168 unmapped helper calls and 33 Make targets remain pending and overlap. The syntax pass still has gaps in nested control flow, object and array effects, optional chains, CSS calculations, media queries and rule merging.

## v0.3.0-dev.2 Linux test run

The Linux x64 run used Node.js 22.22.0. All 8,125 prior checks ran again. Of these, 407 changed from failing to passing, with no regressions. The runner added 691 direct checks and 690 of them passed.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer comparisons | 289 | 0 |
| Go CSS parser comparisons | 699 | 1 |
| Go JS lexer comparisons | 208 | 1 |
| Go JS, TS and TSX output comparisons | 2,190 | 759 |
| Go JSX output comparisons | 442 | 0 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 456 | 878 |
| Go automatic JSX output and diagnostic comparisons | 40 | 0 |
| JS API test tables | 406 | 867 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 354 | 1,116 |
| **Executed** | **5,090** | **3,726** |

The strict command exited with status 1. The inventory includes 1,400 parent Go functions, 4,202 unmapped helper calls and 33 Make targets. They overlap. Dynamic JSX cases and additional TSX diagnostics are still outstanding.

Two differences remain in the currently mapped CSS and lexer groups. For `a/**/b {}`, CSS serialization keeps the separator between identifiers. The upstream printer emits `ab {}` with a warning. For `01289.345`, the lexer reads the fractional part of a non-octal decimal number. The upstream first-token assertion expects `1289`. Both differences remain failures. See [parser references](../../docs/parser-specs.md).

## v0.3.0-dev.1 Linux test run

The Linux x64 run used Node.js 22.22.0. All 6,791 checks from the previous run executed again. Of those, 252 changed from failing to passing, and none regressed. The runner also executed 1,334 newly mapped diagnostic checks. Of those, 324 passed and 1,010 failed. The expanded set is the new Linux baseline.

| Adapter | Passed | Failed |
| --- | ---: | ---: |
| Go CSS printer comparisons | 289 | 0 |
| Go CSS parser comparisons | 641 | 59 |
| Go JS, TS and TSX output comparisons | 1,983 | 966 |
| Go JS, JSX, TS and TSX diagnostic comparisons | 324 | 1,010 |
| JS API test tables | 398 | 875 |
| Plugin test tables | 0 | 97 |
| Wasm CLI tests | 6 | 7 |
| End-to-end CLI tests | 352 | 1,118 |
| **Executed** | **3,993** | **4,132** |

The strict command exited with status 1. The inventory lists 1,400 parent Go functions, 4,706 unmapped helper calls and 33 Make targets. These lists overlap. See [parser references and tests](../../docs/parser-specs.md) for the current scope of the grammar checks.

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
