# Rattlebuild

[![CI](https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml/badge.svg)](https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml)
[![Upstream compatibility](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml/badge.svg)](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml)
[Playground](https://renaesop.github.io/rattlebuild/) · [Releases](https://github.com/renaesop/rattlebuild/releases) · [中文](README.zh-CN.md)

An experimental compiler and bundler for the browser and Node.js. The lexer, parser, JSX lowering, type erasure, tree shaking, CSS and data loaders, source mappings and printer are written in [Rattle](https://github.com/anthropics/rattle) and compiled to WebAssembly. A small JavaScript host loads the module and links virtual files.

**287,056 bytes gzipped** for the Wasm module and its JavaScript host. No runtime packages, worker, filesystem or server-side compilation required. The API is inspired by [esbuild](https://esbuild.github.io/api/). This experimental implementation covers a [subset](#scope) of its behavior.

## Try it

Use Node.js 22.22 or newer. The repository includes the compiled module.

```sh
git clone https://github.com/renaesop/rattlebuild.git
cd rattlebuild
node examples/demo.mjs
```

In a browser, serve `index.mjs` beside `dist/rattlebuild.wasm` over HTTP and import it from a module script. Keep the accompanying license files when redistributing. The [playground](https://renaesop.github.io/rattlebuild/) transforms your input locally without executing it.

```js
import { transform } from './index.mjs'

const { code } = await transform('const greet = (name: string) => "Hello, " + name;', {
  loader: 'ts',
  minify: true,
})
console.log(code)
// const greet=(name)=>"Hello, "+name;
```

### Try syntax minification

Enable `minifySyntax` to simplify expressions and control flow while retaining formatted output. For example, `if (ready) run(6 * 7);` becomes `ready && run(42);`. CSS examples include converting `#ff0000` to `red` and reducing repeated margin or padding values. Choose **Conditional calls** or **Style sheet** in the playground to compare the options.

`minifyWhitespace` controls compact printing independently. `minify: true` enables both passes. Set either individual option to `false` to opt out. The CLI accepts `--minify-syntax`, `--minify-whitespace` and explicit overrides such as `--minify --minify-syntax=false`. Identifier renaming and many syntax rewrites remain unimplemented.

### Try an older target

Choose **Target ES2015** in the playground. Switch to ESNext to see which expressions and class elements need lowering.

```js
import { transform } from './index.mjs'

const { code } = await transform('async function read(x) { return (await x)?.n ?? 42 }', {
  target: ['es2015', 'chrome80'],
})
console.log(code)
```

The [native Rattle passes](docs/parser-specs.md#javascript-target-lowering) handle common class fields and private members, static blocks, async functions and generators, optional chaining, nullish and logical assignment, exponentiation, object spread, selected rest patterns and optional catch bindings. Use `supported: { 'optional-chain': false }` to request a single transform. Related class features share passes, so one unsupported member can cause a whole class to be rewritten.

This is partial syntax lowering. ES5, decorators, some computed keys and patterns, dynamic scopes and some `super` accesses remain unsupported. Output that needs rewriting currently cannot retain source maps, preserved JSX or original formatting. Helpers assume standard built-ins and do not supply polyfills. A BigInt literal lowered to a call still requires `BigInt`. Lowered functions can differ under reflection. Engine targets cover selected JavaScript features only.

### Try TSX

Choose **TSX component** in the playground to switch between the classic factory, automatic runtime and preserved markup.

```js
import { transform } from './index.mjs'

const { code } = await transform('const card = <Card<number> count={42} />', {
  loader: 'tsx',
  jsx: 'preserve',
})
console.log(code) // const card = <Card count={42} />;
```

### Bundle two virtual files

```js
import { build } from './index.mjs'

const { outputFiles } = await build({
  entryPoints: ['main.ts'],
  files: {
    'main.ts': 'import { twice } from "./math.ts"; export const answer = twice(21);',
    'math.ts': 'export function twice(n: number): number { return n * 2 }',
  },
  minify: true,
})
console.log(outputFiles[0].text) // ES module exporting answer = 42
```

## Size

The **200 KB** budget means strictly fewer than **200,000 bytes** after gzip. CI measures the Wasm alone and the sum of separately compressed Wasm and unminified host JavaScript. The test corpus, Node CLI and development tools are separate from the browser payload.

| Payload in bytes | Rattlebuild 0.3.0-dev.6 | esbuild-wasm 0.28.2 (historical) |
| --- | ---: | ---: |
| Wasm | 696,567 | 13,978,850 |
| Wasm, gzip | 275,207 | 3,726,180 |
| Wasm + JS | 734,765 | 14,032,885 |
| Wasm + JS, gzip | 287,056 | 3,741,507 |

This development version exceeds the budget. Development CI uses `npm run size:report` and warns on an overrun for versions ending in `-dev.N`. Other versions enforce the budget. Run the strict check `npm run size` with Node.js 22.22.0 on Linux x64 to measure the current files at gzip level 9. Compression can vary with the platform and zlib build. The reference numbers were measured for v0.1.0 using the published Wasm and browser.min.js. The feature sets differ substantially. These numbers describe transfer size only.

## Scope

The [parser reference](docs/parser-specs.md) maps the ECMA-262 and W3C grammar rules to source files and regression tests. The compiler also implements parts of TypeScript and JSX.

- `transform(source, options)` accepts UTF-8 text or a Uint8Array. Loaders include `js`, `ts`, `jsx`, `tsx`, `css`, `json` and `text`. The native parser covers common expressions, functions, classes, loops, regex literals, template substitutions, destructuring, generics and several kinds of TypeScript annotations. Type annotations are erased without type checking. TypeScript supports common conditional, mapped, template and import types, instantiation expressions, overload erasure and constructor parameter properties. Type-only imports and exports are erased. Implicit import elision is conservative around shadowed names and preserved JSX. With native define semantics, derived parameter properties require a direct `super()` statement. The Rattle compiler folds selected primitive comparisons, unary expressions and concatenations. It keeps the evaluation order of template substitutions.
- Choose **Enum and namespace** in the playground for a TypeScript numeric enum with a reverse lookup and a merged namespace. The native transform supports string and computed members, some constant expressions and repeated declarations. Complete enum inlining, destructured namespace exports and source maps for these expansions remain open.
- `tsconfigRaw` accepts an object or inline JSON with comments and trailing commas. It supports `useDefineForClassFields`, `alwaysStrict`, `strict`, `importsNotUsedAsValues`, `preserveValueImports`, `verbatimModuleSyntax` and JSX factory and runtime settings. A TypeScript target before ES2022 selects assignment semantics by default. Set the separate `target` option to lower JS syntax. Inline settings do not resolve `extends` or load files.
- `jsx` defaults to `"transform"` with configurable `jsxFactory` and `jsxFragment`. Use `"preserve"` for a later JSX pass, or `"automatic"` to import runtime helpers. `jsxDev` emits development locations and `jsxImportSource` selects the runtime package. Set `jsxSideEffects: true` to omit pure annotations. The Rattlebuild option `jsxRuntimeImports: false` uses helpers provided by the caller. The virtual bundler only resolves relative imports, so use a relative runtime path and supply its modules when bundling automatic JSX.
- Modern runtimes can run preserved `using` and `await using` declarations. The compiler does not lower resource disposal to older JavaScript. Top-level asynchronous modules remain unsupported in bundles.
- The JS and TS transforms support `charset: "ascii"` for strings and identifiers. Escaping does not cover all syntax. A tagged template can contain a literal `</script>` in its raw text. Load generated code from a separate file when embedding in HTML.
- The CSS loader handles scope preludes, nested rules, keyframes, custom properties, media and support queries, math expressions and URLs. Syntax minification simplifies supported `calc()` expressions and retains unresolved variables and mixed units where needed. Use `charset: "ascii"` to escape non-ASCII CSS text. At EOF, unfinished CSS blocks and functions retain their values and produce a warning with source locations. An unterminated comment raises a syntax error with the recovered CSS in `partialCode`. Some mismatched delimiters still stop compilation.
- `logOverride` can silence or promote supported warnings in `transform` and `build`. Supported keys include `css-syntax-error`, `invalid-@layer`, `unsupported-@namespace`, `unsupported-css-property` and `bigint`. A promoted error keeps its original location, notes and suggestion. Fatal syntax errors still abort compilation.
- Formatted output is the default. Compact printing removes unnecessary whitespace and many comments. Some license comments may be removed. Preserve required notices separately. `preserveFormatting: true` keeps original JS spacing where possible and preserves CSS source text. JS and TS support source maps with `sourcemap: true`, `"external"`, `"inline"` or `"both"`.
- `build` accepts `stdin` or a virtual file map with one or more entry points. Relative modules may omit extensions and use directory indexes. Named, namespace, default, side-effect imports and re-exports are supported. CSS side effects produce an additional style file. Each entry has its own bundle. Choose `esm`, `cjs` or `iife` via `format`. Mutable CommonJS exports use getters. Some imports and ESM bundle exports still capture their initial value.
- Standalone `transform` accepts `format: 'cjs'` and `format: 'iife'`. External static imports become runtime `require` calls. IIFE output can assign to a `globalName` identifier or a path of literal properties. The compiler rejects executable fragments and prototype traversal in these paths. `keepNames` preserves inferred names on supported function and class transformations. Module format conversion cannot currently preserve source positions.
- `treeShaking` defaults to true for bundles and IIFE transforms, and false for other transforms. The Rattle pass follows references to selected exports. It conservatively keeps calls, property reads and classes. Direct eval, preserved JSX and large inputs can disable pruning.
- `transformSync` and `buildSync` use the same module. Use Node.js 22.22 or initialize with an async call first. `stop()` drops the shared compiled module. Each request has isolated Wasm memory.
- Source files are limited to 256 KiB each. Unicode identifiers use the Unicode 17.0 tables. Some escaped keywords and module names are unsupported. Complete target lowering, identifier mangling, complete TS/JSX and CSS parsing, live bindings, circular dependencies, plugins and many esbuild options remain open. Unsupported constructs may be rejected or change meaning. Do not use the compiler to validate untrusted code.

## CLI

```sh
printf 'const n: number = 42' | node bin/rattlebuild.mjs --loader=ts --minify
printf 'if (ready) run(6 * 7);' | node bin/rattlebuild.mjs --minify-syntax
printf 'function read(x) { return x?.n ?? 42 }' | node bin/rattlebuild.mjs --target=es2015
printf '<div>Hello</div>' | node bin/rattlebuild.mjs --loader=jsx --jsx=automatic
node bin/rattlebuild.mjs main.ts --bundle --format=esm --outfile=out/app.js
node bin/rattlebuild.mjs input.ts --format=cjs --keep-names --tsconfig-raw='{"compilerOptions":{"useDefineForClassFields":false}}'
```

The CLI reads stdin or one entry file. Relative imports are restricted to the working directory. The API uses in-memory files unless the caller supplies a synchronous `readFile` callback. Neither the CLI nor the API runs the compiled output.

## Compatibility tests

[Upstream compatibility](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml) runs separately from the project smoke tests. The [pinned esbuild corpus](test/upstream/) contains the entire v0.28.2 source tree, including every tracked test and snapshot. The runner executes the original JS API, plugin and CLI assertions and compares extracted Go literals. The latest [Linux baseline](test/upstream/README.md#v030-dev6-linux-test-run) records 9,136 passing and 3,332 failing checks. Other suites are pending. **Full compatibility remains open.** The strict job fails until both lists are empty. See the [runner instructions](test/upstream/README.md) for the coverage boundaries.

## Build from source

The portable runtime only needs the two files above. The [compiler workflow](https://github.com/renaesop/rattlebuild/actions/workflows/compiler.yml) can build a branch on Ubuntu and optionally compare it with the last Linux baseline. The strict upstream workflow remains separate. Rebuilding requires x86-64 Linux with AVX2, Git, Bash, curl, tar, zstd, sha256sum, Node.js and npm.

```sh
npm ci --ignore-scripts
npm run setup
npm run build
npm test
npm run size
```

[Setup](scripts/toolchain.sh) checks out the standard library at [3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle), downloads the [community bootstrap](https://github.com/CS21B043/rattle-bench/releases/tag/rattle-3237c1496) and [rattle-wasm v0.1.0](https://github.com/mikamika06/rattle-wasm/releases/tag/v0.1.0), and checks pinned SHA-256 digests. Review the sources before running these third-party tools. Use an isolated build environment.

[Compilation](scripts/compile.sh) uses `rattle mir` on the Rust dialect of Rattle, lowers MIR with the community backend, then runs Binaryen's `wasm-opt -Oz`. The pre-generated identifier table can be refreshed separately with `node scripts/unicode.mjs` on a Node build using Unicode 17.0. The Wasm backend is unverified. The build has no esbuild-wasm dependency.

## License

[MIT](LICENSE) for Rattlebuild's original code. See [NOTICE](NOTICE) and [licenses](licenses/) for the upstream components.
