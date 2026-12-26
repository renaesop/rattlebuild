# [![Rattlebuild](docs/cover.svg)](https://renaesop.github.io/rattlebuild/)

<p align="center">
  <strong>Edit TSX in a browser tab. Watch the React component update.</strong>
</p>
<p align="center">
  <a href="https://renaesop.github.io/rattlebuild/"><b>▶ Open Playground</b></a>　·　<a href="#npm-preview">Quick start</a>　·　<a href="#benchmarks">Benchmarks</a>　·　<a href="README.zh-CN.md">中文</a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/rattlebuild"><img alt="npm next" src="https://img.shields.io/npm/v/rattlebuild/next?label=npm%20next&amp;color=47bc90"></a>
  <a href="https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-397b72"></a>
</p>

**Rattlebuild** is an experimental compiler and bundler written in [Rattle](https://github.com/anthropics/rattle). Compile JavaScript, TypeScript, JSX and CSS locally with the same WebAssembly binary in the browser and Node.js. The API follows a [subset of esbuild](#scope).

| Full browser download | Runtime npm dependencies | [esbuild 0.28.2 direct checks](test/upstream/README.md#esbuild-0282-compatibility-update) |
| :---: | :---: | :---: |
| **809 KB** · Brotli | **0** | **16,819 / 16,828** |

[![Rattlebuild playground with a TSX editor and a live React preview of a mountain lake](docs/playground.png)](https://renaesop.github.io/rattlebuild/)

**Try a sunset.** In the [playground](https://renaesop.github.io/rattlebuild/), open `trails.ts` and change the first `'alpine'` to `'sunset'`. Watch the lake change color. Compilation runs in your tab and the preview runs in a sandboxed iframe.

[Releases](https://github.com/renaesop/rattlebuild/releases) · [Upstream tests](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml) · [MoonBit ES module linker](https://github.com/renaesop/rattlebuild/tree/moonbit-esm/moonbit)

## npm preview

```sh
npm install rattlebuild@next
```

The package includes the full compiler, TypeScript declarations and the `rattlebuild` CLI. The preview exceeds the 200 KB release budget. Known differences include ES5 prototype handling, static `super` and async generator output, and CLI access outside the working directory. The CLI limits each input to 256 KiB.

```js
import { initialize, transform, stop } from 'rattlebuild'

await initialize()
const result = await transform('const answer: number = 42', { loader: 'ts' })
console.log(result.code)
await stop()
```

Initialization is optional in Node.js. The full browser entry can preload a trusted Rattlebuild binary with `initialize({ wasmURL, worker: false })` or `initialize({ wasmModule })`. Compilation runs on the calling thread. Call `stop()` before initializing again.

## Benchmarks

We bundled the same **65-file, 48,923-byte** ES module project with webpack 5.114.4, esbuild and esbuild-wasm 0.28.2, and Rattlebuild 0.3.0-dev.84. Every output ran and returned the expected checksum across all 64 imported functions.

**Rattlebuild took 57.0% less time than esbuild-wasm on the first Chromium build.** Once warm, esbuild-wasm built the project in 406.00 ms and Rattlebuild in 561.30 ms. Native esbuild was fastest on warm Node.js builds.

The full browser compiler and JS host totaled **808,978 bytes** for Rattlebuild and **2,720,092 bytes** for esbuild-wasm with Brotli, a **70.3%** reduction. The timed runs used uncompressed files over local HTTP.

![Median first and warm build times in milliseconds. Shorter is faster.](docs/benchmark.svg)

| Host | Engine | First ms | Warm ms | Bundle B | Bundle gzip B |
| --- | --- | ---: | ---: | ---: | ---: |
| Node.js | esbuild · native | 53.46 | 15.25 | 50,755 | 3,820 |
| Node.js | webpack · JS | 793.37 | 78.60 | 76,137 | 6,407 |
| Node.js | esbuild-wasm | 1,361.84 | 137.92 | 50,755 | 3,820 |
| Node.js | **Rattlebuild · Wasm** | 1,675.09 | 1,471.59 | 50,771 | 3,841 |
| Chromium | esbuild-wasm | 2,329.00 | 406.00 | 51,275 | 3,866 |
| Chromium | **Rattlebuild · Wasm** | 1,001.80 | 561.30 | 51,291 | 3,886 |

Node.js v22.22.0 read from disk. Chromium 156.0.8078.79 ran both Wasm compilers on the main thread using the same in-memory plugin. webpack runs here on Node.js. It has no equivalent official browser Wasm compiler for this test.

First build includes compiler import and initialization. Warm runs repeat the full build. Medians cover 5 first builds and 25 warm builds per engine. All target ES2022 with minification and source maps off. The last two columns measure generated JS. We used Linux x64 on an INTEL(R) XEON(R) PLATINUM 8573C with a four-core quota.

[Method and reproduction](benchmark/README.md) · [Raw samples](benchmark/results.json) · [Fixture generator](benchmark/workload.mjs)

```sh
npm ci --ignore-scripts
npm run build:browser
npm ci --prefix benchmark --ignore-scripts
CHROME_BIN=/usr/bin/chromium npm run bench --prefix benchmark
```

## esbuild compatibility

Rattle implements the lexer, parser, JSX lowering, type erasure, tree shaking, CSS and data loaders, source position tracking and printer. The JavaScript host loads Wasm, links modules, assembles source maps, invokes plugins and handles file I/O.

The JavaScript API's `version` and the CLI's `--version` report the pinned esbuild target, `0.28.2`. Use `rattlebuildVersion` for the installed Rattlebuild release. The target version does not imply complete compatibility. See [the upstream checks](test/upstream/README.md) for coverage.

Minified CSS follows esbuild's byte rounding, shorthand merging and nesting rules by default. Set `preserveCSSSemantics: true` in `transform` or `build` to keep Rattlebuild's more conservative color precision, fallback order, selector specificity and conditional import ordering. This affects CSS only.

When lowering `import(name)` to `require`, a simple identifier is read inside the promise callback. Reassigning it immediately can change which module loads. Syntax minification can also change coercion order, and tree shaking can skip unused imported getters. The CLI still confines reads to the working directory, the 256 KiB source limit applies, and ES5 output preserves own `__proto__` data properties.

## Live playground

Open the [playground](https://renaesop.github.io/rattlebuild/) and edit `App.tsx`, `trails.ts` or `styles.css`. Rattlebuild bundles the virtual files in a local Web Worker. **Preview** renders the default React component in a sandboxed iframe. **Output** shows the generated JavaScript and CSS. Use **Settings** to turn off automatic runs or change the target and JSX mode. **Run** or Ctrl/⌘ + Enter rebuilds the project. Switching templates retains your edits until you reload the page.

The editor uses React, Radix UI and CodeMirror. The isolated preview includes React and React DOM 18.3.1. It supports local imports and blocks external requests for scripts and data. Only run code you trust. A long-running program can still freeze the tab. The playground has its own dependencies and lockfile.

To build the Pages site locally, run the following commands from the repository root. The browser tests use a local Chrome or Chromium installation. Set `CHROME_BIN` to override its location.

```sh
npm ci --ignore-scripts
npm run build:browser
npm ci --prefix playground --ignore-scripts
npm run build --prefix playground
npm test --prefix playground
python3 -m http.server 4173 --bind 127.0.0.1 --directory _site
```

## Try it

Use Node.js 22.22 or newer. The repository includes the compiled module.

```sh
git clone https://github.com/renaesop/rattlebuild.git
cd rattlebuild
node examples/demo.mjs
```

In a browser, serve `index.mjs` beside `dist/rattlebuild.wasm` over HTTP and import it from a module script. Keep the accompanying license files when redistributing.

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

`minifyWhitespace` controls compact printing. `minifyIdentifiers` shortens local bindings and labels. `minify: true` requests all three passes. Disable any one with an explicit `false`, for example `--minify --minify-identifiers=false`. The name pass is conservative around `eval`, `with`, `keepNames`, public declarations and escaped names. Explicit renaming does not support source maps or preserved formatting. With preserved JSX, [property renaming](test/jsx80.test.mjs) supports transforms and builds with `bundle: false`. Bundling and identifier minification remain unsupported in that mode.

Use `mangleProps: /_$/` only for properties private to your code. Pass `reserveProps` to exclude matching names and `mangleQuoted: true` to include supported string keys. The current pass handles identifier-shaped keys. Pass `mangleCache: {}` and reuse the returned cache across calls. A `false` cache value protects a property. Avoid computed names and interactions with external code that expects the original spelling.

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

When targeting ES2015, simple public fields use a shared helper that creates own data properties. Rest bindings such as `function pick({id, ...rest}) { return rest }` work in common functions, methods, constructors and arrows. Generator parameters, nested patterns and parameter lists with interdependent defaults can still fail to lower.

Use `supported: { decorators: false }` to lower class auto-accessors. Simple accessors can use native private storage or separate WeakMaps. A computed getter and setter [share the converted key](docs/parser-specs.md#template-objects-and-private-field-initialization). More complex cases use the class transform. See [accessor and control-flow examples](docs/parser-specs.md#accessors-control-flow-and-undefined-values).

Engine targets track the availability of classes, arrows, parameter lists, loops and regular expression features separately. For example, `target: 'chrome49'` accepts a class declaration and rewrites private fields. Set `supported: { arrow: false }` to lower arrows independently. A regular expression using unsupported syntax may become a `new RegExp(...)` call. The runtime must still implement that feature. [Target examples and limitations](docs/parser-specs.md#partial-engine-support) cover captures, helpers and source locations.

Use `target: 'es5'` for a subset of earlier syntax. It handles common arrow functions, template literals, object shorthand, object spread and module wrappers. The compiler reports unsupported constructs such as user-written `let`, `const`, classes and generators. Dynamic lookup of captured `arguments` can also prevent conversion.

Class declarations can [suspend while evaluating computed names](docs/parser-specs.md#computed-fields-and-suspended-class-evaluation). For example, `class Record { [await key()] = 1 }` inside an async function computes the key once when the declaration runs. Each new instance receives its own field. Some anonymous class expressions with multiple such keys remain unsupported.

[Async methods](docs/parser-specs.md#super-properties-in-async-methods) can update a property such as `super.count += await delta()` or call `super.run?.(await input())` on the original receiver. Deleting a super property is unsupported when lowering async methods.

This is partial syntax lowering. Decorated private member lowering, some computed keys and patterns, dynamic scopes and some `super` accesses remain unsupported. Output that needs rewriting currently cannot retain source maps, preserved JSX or original formatting. Helpers assume standard built-ins and do not supply polyfills. Static BigInt property names use exact decimal keys, even above `Number.MAX_SAFE_INTEGER`. A BigInt value lowered to a call still requires `BigInt`. Lowered functions can differ under reflection. For example, an arrow emitted as an ordinary ES5 function can be called with `new`. Try **Field decorator** in the playground. ESNext preserves the decorator, while ES2022 emits initialization code for the public field. Legacy TypeScript decorators use `tsconfigRaw: { compilerOptions: { experimentalDecorators: true } }`.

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

### Load a virtual module with a plugin

Choose **Virtual plugin** in the [playground](https://renaesop.github.io/rattlebuild/). This example uses the same in-memory plugin in Node.js or the browser.

```js
import { build } from './index.mjs'

const result = await build({
  files: {},
  stdin: { contents: 'import { factor } from "virtual:settings"; export const answer = 21 * factor' },
  plugins: [{
    name: 'settings',
    setup(build) {
      build.onResolve({ filter: /^virtual:settings$/ }, () => ({ path: 'settings', namespace: 'virtual' }))
      build.onLoad({ filter: /^settings$/, namespace: 'virtual' }, () => ({
        loader: 'ts', contents: 'export const factor: number = 2',
      }))
    },
  }],
  bundle: true, format: 'esm', write: false,
})
console.log(result.outputFiles[0].text)
```

Async builds support `onStart`, `onResolve`, `onLoad`, `onEnd`, `onDispose` and `build.resolve`. Use `context(options)` for `rebuild()`, `cancel()`, polling with `watch()` and cleanup with `dispose()`. Await cancellation before starting a replacement build. Concurrent rebuilds share one job. Successful disk writes happen before `onEnd`. Always dispose a watch context in a `finally` block.

In Node.js, entry points without `files` or `readFile` may read real files, including absolute paths and imports outside the working directory. Specifying `outfile` or `outdir` enables disk output by default for those builds. Use `write: false` to receive the output files in memory. Supply `files: {}` for a virtual graph with no implicit filesystem access. Plugins are trusted JavaScript with the permissions of the host. The CLI keeps its separate working-directory restrictions.

### Local development server

In Node.js, `ctx.serve()` builds on request. It listens on IPv4 loopback by default. Set `port: 0` to have the OS pick a port. Without `servedir`, it serves the generated outputs under the URL root.

```js
import { context } from './index.mjs'

const ctx = await context({
  stdin: { contents: 'const n: number = 42', loader: 'ts' },
  outfile: 'out/app.js',
  write: false
})
try {
  const { hosts, port } = await ctx.serve({ port: 0 })
  const response = await fetch(`http://${hosts[0]}:${port}/app.js`)
  console.log(await response.text())
} finally {
  await ctx.dispose()
}
```

For file entry points, call `await ctx.watch()` to rebuild on edits. An EventSource connected to `/esbuild` receives a `change` event listing added, removed and updated paths. A `copy` entry keeps its original bytes and extension. When a recently changed disk input is empty, the watcher retries it up to four times at 60 ms intervals. A file that stays empty is published as empty. A slower in-place write can still expose incomplete data. Prefer an atomic rename when generating inputs, or allow for the write interval with `await ctx.watch({delay: 100})` (milliseconds). Under heavy concurrent access on macOS, a reader can occasionally get `ENOENT` during replacement. Readers that need continuous access should retry the open. Plugin-free disk watches started on the main thread use a Node worker. Plugins and in-memory builds run in the calling thread. Keep the package's `lib/` folder for these Node APIs.

Disk watches track configuration files and inherited settings. If configuration parsing fails, a watch can remove unchanged outputs it generated on the previous build. An output edited independently is left in place. A manual `ctx.rebuild()` outside watch mode leaves the previous output in place on a configuration error.

Use the server for local development with trusted inputs. Set `servedir` only to a dedicated public folder containing the output directory. An explicit `fallback` file is also public. Keep secrets outside both paths. HTTPS needs both `keyfile` and `certfile`. Cross-origin access requires an explicit `cors.origin`. See the [server tests](test/serve.test.mjs) for examples.

### Split ES modules

```js
import { build } from './index.mjs'

const result = await build({
  files: {
    'main.js': 'export const load = () => import("./lazy")',
    'lazy.ts': 'export const answer: number = 42',
  },
  entryPoints: ['main.js'],
  bundle: true, format: 'esm', splitting: true,
  outdir: 'dist', chunkNames: 'chunks/[name]-[hash]',
  write: false, metafile: true,
})
console.log(result.outputFiles.map(file => file.path))
```

The entry imports a separate chunk only when `load()` is called. Keep the relative paths intact when serving the files. The Rattle pass groups static dependencies by which entries reach them. Multiple entries share the same module cache. `entryNames` and `chunkNames` support `[dir]`, `[name]`, `[ext]` and `[hash]`. For a separate asset origin set `publicPath`. The CLI accepts `--bundle --format=esm --splitting --outdir=dist`.

When each chunk has at most one ES module body, the linker can emit [native imports and re-exports](test/split-bindings41.test.mjs). A write through one entry is visible through the other entry and through a later dynamic import. The output hash includes dependencies, template and public path. In the metafile, an entry that only forwards a binding can contribute zero input bytes. More complex graphs, source maps and identifier minification still use the wrapper path and can differ from esbuild.

When a dependency dynamically imports the entry that re-exports it, [compatible ESM graphs](test/lazy69.test.mjs) can reuse the entry namespace with or without splitting. Reading a re-export after a mutation then returns the new value. A single-file build can use `import(import.meta.url)` when the target supports it.

### Load a module by name and inject a binding

```js
import { build } from './index.mjs'

const { outputFiles } = await build({
  files: {
    'app.js': 'export const read = key => import("./items/" + key + ".js").then(m => m.default + offset)',
    'items/one.js': 'export default 41',
    'settings.js': 'export const offset = 1',
  },
  entryPoints: ['app.js'],
  inject: ['./settings.js'],
  bundle: true, format: 'esm', write: false,
})

const app = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))
console.log(await app.read('one')) // 42
```

The Rattle parser recognizes relative paths assembled with string concatenation or template substitutions in `import()` and `require()`. A substitution after a slash can span directories. The host lists matching files during the build. The generated code evaluates the path once per call and runs only the selected module. A missing key rejects the import promise or throws from `require`. A pattern with no matches emits `empty-glob`.

For a single output file, equivalent templates and concatenations can [share a lookup table](test/glob61.test.mjs). Each call evaluates its own path. A successful CommonJS load can serve both `require()` and `import()`. Repeated imports get the same namespace. Different import attributes keep separate modules even when they select the same file.

With ESM splitting, [cyclic re-exports](test/bindings67.test.mjs) can share a live binding. For example, if two entries both re-export a counter, calling its increment function through either entry updates both views. The linker checks for name collisions before combining module scopes.

With `splitting: true` and ESM output, separate entries and dynamic imports can [share a CommonJS factory](test/split66.test.mjs) for the same leaf module. A successful load initializes that module once. A failed synchronous load can be retried. Static imports run before the entry body, while a `require()` inside a callback waits for that callback.

The CLI [limits input reads](test/cli66.test.mjs) to 256 KiB per file or stdin stream. It rejects a longer stream as soon as it reads one extra byte, even if the writer is still open. Existing outputs survive this error. Input paths must stay inside the working directory.

Use quoted patterns such as `rattlebuild 'src/**/*.ts' --bundle --outdir=out` for entry points. The CLI accepts `--inject:./settings.js`. Injection resolves files through the build hooks and respects local bindings. Without bundling, a declaration in the entry can still shadow a global read by the injected module. Injection across dependency cycles and source maps for injected code remain incomplete.

To rebuild on file changes, run `rattlebuild src/main.ts --bundle --outfile=dist/app.js --watch`. Closing stdin stops the watcher. Use `--watch=forever` to keep it running and `--watch-delay=100` to wait 100 ms after a change. A failed rebuild leaves previous outputs in place. With `--mangle-props=_$ --mangle-cache=names.json`, the CLI reuses property names across builds. Keep the cache inside the working directory and separate from input and output files. See the [CLI tests](test/cli64.test.mjs).

### Bundle a CSS Module

Choose **CSS Modules** in the playground to try local selectors. In the following build the JS export `name` has the value `card_title`. The second output contains the selector `.theme .card_title`.

```js
import { build } from './index.mjs'

const { outputFiles } = await build({
  files: {
    'app.js': 'import styles from "./card.module.css"; export const name = styles.title',
    'card.module.css': ':global(.theme) .title { color: red }',
  },
  entryPoints: ['app.js'],
  outfile: 'dist/app.js',
  format: 'esm',
  bundle: true,
  write: false,
})
console.log(outputFiles.map(file => file.path))
```

The `local-css` and `global-css` loaders set the default selector scope. Files ending in `.module.css` use local scope automatically. A local class can compose other local classes or names declared with `from global`. The same mapping links local `@keyframes` to `animation-name` and `animation` declarations. Names in `var()` or `env()` stay unchanged. Local container names remain incomplete.

The [CSS linker](docs/parser-specs.md#css-import-order-and-module-names) reserves global names before it allocates local names across stylesheets. If two files named `card.module.css` both declare `.title`, only the conflicting name needs a suffix. Read generated class names from JS exports, especially with `minifyIdentifiers`. Changes to the default object leave named exports unchanged. To re-export a class through JavaScript, use `export { title } from "./card.module.css"`. A bare `export *` skips the CSS class names.

Repeated imports preserve the first declaration of a named layer and the order of the surviving rules. The linker rejects a mix of external and inline rules that would split a single anonymous layer. Some conditional layer combinations and minified JS binding names still differ from esbuild.

For cross-file composition, add `'base.module.css': '.base { display: grid }'` to the files above and replace the card stylesheet with `.title { composes: base from "./base.module.css"; color: red }`. The exported `name` becomes `"base_base card_title"`. Bundling includes both rules. The [composition tests](test/composition35.test.mjs) cover repeated dependencies, cycles, missing classes and plugin rebuilds.

### Set build constants

Try **Build constants** in the playground. This example removes the debug branch, keeps the function parameter local and exports the string `production`.

```js
import { transform } from './index.mjs'

const { code } = await transform(
  'if (DEBUG) trace(); export const mode = process.env.NODE_ENV; export function local(DEBUG) { return DEBUG }',
  { define: { DEBUG: 'false', 'process.env.NODE_ENV': '"production"' }, minifySyntax: true },
)
console.log(code)
```

Values are strings containing JSON or a reference such as `config.mode`. The native pass resolves identifiers before rewriting reads and shares array and object constants within each module. It rejects `with` statements and preserved JSX when substitutions are enabled. `drop: ['debugger', 'console']` removes debugger statements and common direct console method calls including their argument side effects. Indirect calls and dynamic property accesses have limited support.

With `absPaths: ['log']`, compiler diagnostics show absolute input paths. Add `'code'` to use absolute paths in generated source comments, or `'metafile'` for paths in JSON build metadata. The equivalent CLI flag is `--abs-paths=log,metafile` for logs and metadata. These settings can expose local directory names. Review output before sharing it. The CLI requires `--outfile` or `--outdir` when writing a metafile.

Use `formatMessages(messages, { kind: 'warning' })` for source excerpts or add `logStyle: 'visualstudio'` for file and line diagnostics. Pass the result of a build with `metafile: true` to `analyzeMetafile(result.metafile, { verbose: true })` for byte counts and import paths. Both helpers have synchronous versions ending in `Sync`. Byte contributions are estimates. Terminal formatting and diagnostic codes still differ for some messages.

## Compact browser build

Run these commands from the repository root. The browser build uses the checked-in Wasm, so it needs no Rattle toolchain.

```sh
npm ci --ignore-scripts
npm run build:browser
```

Serve `dist/browser/` as your static root, or copy its contents to a subdirectory. Import `./index.mjs` as usual. Keep `dist/rattlebuild.wasm` at its relative path and include the license files. Terser removes formatting and shortens local names at build time. The public API and the Node entry point are unchanged.

For a bundled application that only transforms single files, import the named `transform` or `transformSync` export from the package entry. A tree-shaking bundler can drop unused build and plugin code. Keep the full Wasm file next to the output at `./dist/rattlebuild.wasm`. The table below measures direct browser imports of the full API.

| Browser asset | Uncompressed | gzip | Brotli |
| --- | ---: | ---: | ---: |
| `index.mjs` | 357,875 | 118,663 | 101,146 |
| `dist/rattlebuild.wasm` | 2,415,407 | 895,516 | 707,832 |
| Total bytes | 2,773,282 | 1,014,179 | 808,978 |

Each asset has a plain file, a `.gz` copy and a `.br` copy. A server that supports precompressed files can select one per request using `Accept-Encoding`, set the corresponding `Content-Encoding` and send `Vary: Accept-Encoding`. Keep the original URLs and MIME types (`text/javascript` and `application/wasm`). On a host that handles compression itself, deploy only the plain files and licenses. Run `npm run test:browser` to rebuild and check both encodings and the compact API.

### Loading the compiler on demand

With development dependencies installed on Linux x64, run `npm run setup` to prepare the toolchain, then `npm run build:transform`. Run `npm run test:transform` to rebuild and test both entries. Choose one entry from `dist/transform/`.

| Entry and workload | gzip bytes | Brotli bytes |
| --- | ---: | ---: |
| `index.mjs`, scripts or data only | 790,634 | 622,111 |
| `index.mjs`, CSS only | 208,285 | 168,984 |
| `index.mjs`, both | 974,653 | 769,535 |
| `lazy.mjs`, scripts or data first | 791,926 | 623,230 |
| `lazy.mjs`, CSS first | 209,577 | 170,103 |

`index.mjs` exports `transform`, `transformSync`, `stop` and both version strings. Deploy it with `dist/script.wasm`, `dist/css.wasm` and the licenses. The loader selects the module, including when `default` infers a loader from the file name. A CSS transform with `globalName` also needs the script module to validate the name.

`lazy.mjs` also supports builds, contexts, message formatting and metafile analysis. Include the `full/` directory with this entry. The first `build` or `context` downloads the complete browser host and Wasm, an additional 808,978 bytes with Brotli. Subsequent transforms reuse the full compiler after a successful build or context creation. Prefer `dist/browser/index.mjs` if most sessions need bundling.

In browsers, warm each language with an async `transform` before using `transformSync`. The mixed entry requires a successful async `build` or `context` before `buildSync`. Concurrent requests share compilation and `stop()` clears the caches. All entries retain the input size and path limits.

## Size

The **200 KB** budget means strictly fewer than **200,000 bytes** after gzip. CI measures the Wasm alone and the sum of separately compressed Wasm and unminified host JavaScript. The test corpus, Node CLI, Node server and worker modules, and development tools are separate from the browser payload.

| Payload in bytes | Rattlebuild 0.3.0-dev.84 | esbuild-wasm 0.28.2 (historical) |
| --- | ---: | ---: |
| Wasm | 2,415,407 | 13,978,850 |
| Wasm, gzip | 895,516 | 3,726,180 |
| Wasm + JS | 3,049,762 | 14,032,885 |
| Wasm + JS, gzip | 1,076,456 | 3,741,507 |

This development version exceeds the budget. Development CI uses `npm run size:report` and warns on an overrun for versions ending in `-dev.N`. Other versions enforce the budget. Run the strict check `npm run size` with Node.js 22.22.0 on Linux x64 to reproduce this measurement of the files at gzip level 9. Compression can vary with the platform and zlib build. The reference numbers were measured for v0.1.0 using the published Wasm and browser.min.js. The feature sets differ substantially. These numbers describe transfer size only.

The full build runs [a final Wasm code generation step](scripts/wasm-codegen.mjs) after Binaryen. It shares repeated stack guards, diagnostic locations and paired stores, and simplifies branch conditions in iterator specializations. The most frequently referenced functions retain their original instruction sequences. Extra calls can slow some workloads. The generated module has the same four host imports and requires no runtime package. Run `node --test test/wasm-codegen.test.mjs` to check memory traps, stack guards and diagnostics.

## Scope

The [parser reference](docs/parser-specs.md) maps the ECMA-262 and W3C grammar rules to source files and regression tests. The compiler also implements parts of TypeScript and JSX.

- [JSX runtime imports](test/jsx-imports78.test.mjs) follow authored dependencies during bundling. [Property renaming](test/props79.test.mjs) tracks annotated strings and [decorator keys](test/decorator-props79.test.mjs). [CSS Modules](test/css-modules78.test.mjs) scope container and counter style names.
- **Bundler diagnostics** — [Import and export errors](test/diagnostics77.test.mjs) identify individual requests. [Configuration diagnostics](test/config78.test.mjs) point to inherited TypeScript settings. [Static import chains](test/await77.test.mjs) show why a synchronous load reaches top-level await. Some transforms still lose original positions.
- **Asset names and split modules** — [File re-exports](test/hash76.test.mjs) include public paths in entry hashes. [Shared bindings](test/hybrid76.test.mjs) let an entry and a lazy `require` observe the same updates when the entry is an isolated ESM module. Complex dependency graphs and some source map builds still use wrappers that can capture stale values.
- **Properties and selectors** — [Computed property names](test/property75.test.mjs) keep `__proto__` as an own key. [CSS nesting](test/css75.test.mjs) preserves malformed selector boundaries that could otherwise activate a rule. [Async methods](test/async75.test.mjs) keep the result of a super lookup while evaluating an awaited argument.
- **Module loading** — A [glob that includes its own entry](test/link74.test.mjs) can read partial CommonJS exports. [Minified factories](test/minify74.test.mjs) cache successful loads and allow retries after an exception. The [CLI](test/platform74.test.mjs) warns about mismatched import spelling on case-insensitive volumes and checks file identity before writing.
- **Script and class receivers** — [CommonJS scripts](test/link73.test.mjs) retain the initial exports object as top-level `this` in arrows and computed class keys. Fields, methods and static blocks have their own receivers. [Private calls](test/private73.test.mjs) preserve the receiver when a chain short-circuits or reads a getter.
- **Object spread and names** — [Object rest and spread](test/ts73.test.mjs) share generated helpers for copying enumerable properties. [Name preservation](test/dce73.test.mjs) also handles supported single-file JS builds without source maps or code splitting. Computed names and custom static names limit this optimization.
- **Injection and aliases** — [Injected bindings](test/inject72.test.mjs) can replace dotted names in JS, JSX and TypeScript. A provider can still read the original global while it initializes. [Named imports and namespace re-exports](test/link72.test.mjs) can share a host module in CommonJS and IIFE output. The linker keeps nested `var` initializers in their original branches and loops.
- **CSS import order** — By default, a [conditional layer declaration](test/esbuild-parity.test.mjs) can place an `@supports` or `@media` block before an external `@import`, as in esbuild 0.28.2. Browsers may ignore the subsequent imports.
- **Module bindings** — Named imports in supported static ESM cycles share one live binding. An early read of an uninitialized lexical still throws. Namespace constructor calls and class heritage can use direct bindings. A method call through the namespace keeps its receiver. The CommonJS linker also shares one facade when an ESM entry requires itself.
- **Class accessors and comments** — The compiler lowers more auto-accessor declarations, including computed symbol names. The printer keeps comments in JSX expressions, return values and import attributes. When several imports become one namespace import, only the first commented attribute clause survives.
- **Legacy decorators** — Methods can see the class replacement after decoration while static initialization sees the original class. Classes with both computed member names and static initializers still retain their original internal class binding.
- **TypeScript module files** — For `transform`, set `loader: 'default'` and a `.mts` or `.cts` `sourcefile` to use the same restrictions as automatic file loading. Use `value as T` and `<T,>(v: T) => v` to avoid ambiguous syntax. An explicit `loader: 'ts'` selects ordinary TypeScript syntax. Common declaration, delimiter and expression errors preserve earlier ambiguity diagnostics. Other combinations of syntax errors may still differ.
- **Data loader migration in dev.21** — `transform` and `transformSync` now return CommonJS by default for `json` and `text`. Pass `format: 'esm'` to keep using a default import. When converting JSON to ESM, [named exports](docs/parser-specs.md#json-export-names-and-commonjs-re-exports) share their values with the default object. Targets that support arbitrary module names can import a key such as `"x-y"` under a local alias. Use the default object for unpaired surrogates, the key `default` or unsupported names.
- `transform(source, options)` accepts UTF-8 text or a Uint8Array. Loaders include `js`, `ts`, `jsx`, `tsx`, `css`, `json` and `text`. The native parser covers common expressions, functions, classes, loops, regex literals, template substitutions, destructuring, generics and several kinds of TypeScript annotations. Type annotations are erased without type checking. TypeScript supports common conditional, mapped, template and import types, instantiation expressions, overload erasure and constructor parameter properties. Type-only imports and exports are erased. Implicit import elision is conservative around shadowed names and preserved JSX. Derived constructors can initialize parameter properties after a direct, conditional or returned `super()` call. The Rattle compiler folds selected primitive comparisons, unary expressions and concatenations. It keeps the evaluation order of template substitutions.
- Choose **Enum and namespace** in the playground for a TypeScript numeric enum with a reverse lookup and a merged namespace. The native transform supports string and computed members, some constant expressions and repeated declarations. Namespace exports can destructure objects and arrays. A top-level `export = value` assigns to `module.exports` after the module body runs. Constant members and the UTF-16 length of string values can be folded. Dynamic initializers, writes or passing an enum object to other code can prevent inlining. Source maps for these expansions remain open.
- File builds and virtual bundles can resolve dependencies and inherited TypeScript settings using Yarn Plug’n’Play. The resolver reads `.pnp.data.json` and recognizes static registry data in common `.pnp.cjs` and `.pnp.js` files without executing them. Node builds and the CLI can read [stored and deflated ZIP entries](test/archive70.test.mjs) in memory. The archive and each requested member must each fit in 256 KiB. Encrypted archives, ZIP64, archive links, `ignorePatternData` and arbitrary initialization code are unsupported. The 256 KiB input limit also applies to manifests. See the [Plug’n’Play tests](test/pnp37.test.mjs).
- With `preserveCSSSemantics: true`, the bundler can preserve [layer order before an external import](test/import-layers53.test.mjs) with a `data:text/css` import under the same conditions. A content security policy that blocks `data:` styles can prevent the layer order from taking effect.
- When bundling, an [injected file with the copy loader](test/inject-copy52.test.mjs) keeps its original bytes. Entries import the emitted asset for its side effects. This requires `bundle: true`.
- [Dependency scanning and tree shaking](docs/parser-specs.md#unreachable-requests-and-declaration-effects) skip module requests in the catch clause of an empty try block and in branches excluded by a literal condition. The compiler retains reachable finally blocks, computed keys with side effects and static field initialization. It can drop unused object or class declarations whose only work is inside methods or instance initializers.
- [Standard decorators](docs/parser-specs.md#public-decorators-and-async-tasks) on named classes with public members can use a separate initialization queue for each field and auto-accessor. A replacement class receives static values before its class initializers run. Private decorators and some combinations of computed names, inheritance and static initialization remain unsupported.
- [Node.js imports of CommonJS bundles](docs/parser-specs.md#commonjs-exports-and-node-imports) can access statically known named exports with `platform: "node"`. The default import exposes the CommonJS object with live getters. A named import keeps the value Node read during loading. A shared external star and default re-export can use one host load.
- [Minified conditions](docs/parser-specs.md#conditional-exits-and-minified-output) can use optional chaining for guarded method calls and simplify early returns at a function boundary. The printer handles property access on function and class expressions for Safari before 16.3. Nonempty compact JavaScript from `transform` ends with a newline.
- [Block functions](docs/parser-specs.md#block-functions-and-runtime-require) can retain their outer script binding when bundled into a strict ES module. A dynamic `require` reference in ESM or IIFE output can use a loader provided by the host. Calling it without a loader throws. Empty ES modules have no implicit default export.
- With the default browser [package entry selection](docs/parser-specs.md#package-entry-points-and-linked-names), importing and requiring the same dual-entry package can share one CommonJS instance. An import alone can still use the ES module. Custom `mainFields` and conditional exports can select separate files.
- [CommonJS bundles](docs/parser-specs.md#commonjs-factories-and-entry-scope) can defer a local module until its first `require`. Repeated calls share its exports, cycles observe partially initialized modules and a failed load can be retried. The new factory printer handles closed dependency graphs with synchronous local loads. Mixed export graphs, code splitting, source maps and whitespace minification still use other linker paths.
- File builds look for the nearest `tsconfig.json` or `jsconfig.json` outside `node_modules`. Use `tsconfig` or `--tsconfig=project.json` to select a file. File configurations can extend relative files, packages or arrays of bases. The resolver supports `baseUrl`, `paths` and `${configDir}`. A virtual `files` map can include configuration files directly. See the [configuration tests](test/tsconfig32.test.mjs).
- `tsconfigRaw` accepts an object or inline JSON with comments and trailing commas. It supports `useDefineForClassFields`, `alwaysStrict`, `strict`, `importsNotUsedAsValues`, `preserveValueImports`, `verbatimModuleSyntax` and JSX factory and runtime settings. A TypeScript target before ES2022 selects assignment semantics by default. Set the separate `target` option to lower JS syntax. Inline settings skip configuration discovery and `extends`. Inline `paths` use the working directory unless `baseUrl` overrides it. Choose one of `tsconfig` and `tsconfigRaw`.
- `jsx` defaults to `"transform"` with configurable `jsxFactory` and `jsxFragment`. Use `"preserve"` for a later JSX pass, or `"automatic"` to import runtime helpers. `jsxDev` emits development locations and `jsxImportSource` selects the runtime package. With `minifySyntax`, unused JSX can disappear while component reads and calls in props still run in order. Set `jsxSideEffects: true` to keep factory calls. The Rattlebuild option `jsxRuntimeImports: false` uses helpers provided by the caller. For automatic JSX with a virtual `files` map, supply the runtime modules and set `bundle: true` to enable package resolution.
- Binding checks distinguish lexical declarations, parameters and hoisted `var` names. Class checks resolve private names across nested classes. Diagnostics include duplicate properties and JSX attributes, writes to private methods and ambiguous combinations of `??`, `&&` and `||`. Use `logOverride` to change warning levels.
- `supported` accepts `generator`, `const-and-let`, `import-assertions` and `import-attributes`. A disabled generator or lexical declaration can produce a syntax diagnostic. The compiler can emit `var` for generated bindings. Some checks run after tree shaking, and async generators and async iteration share a lowering pass.
- Standalone transforms and unbundled builds can lower dynamic imports to Promise and host `require` calls on older targets or with `supported: { 'dynamic-import': false }`. A specifier is read before the asynchronous load. This form requires both runtime APIs and rejects conflicting top-level bindings or imports inside a `with` scope.
- A standalone transform can split a conditional dynamic import with two literal paths. When neither import option syntax is supported, an expression with potential side effects in the second argument produces a diagnostic. [Bundled conditional requests](test/conditional62.test.mjs) support nested literal alternatives, relative glob patterns and computed paths. Only the selected branch loads its dependency. [Deferred ES modules](test/graph62.test.mjs) can share initialization across static imports, dynamic imports and CommonJS calls.
- [Optional method calls](test/reference43.test.mjs) can save the receiver before a getter runs, including in parameter defaults. Some other optional chains still use loose null checks or read simple identifiers twice. This can affect `document.all` and global accessors.
- Set `supported: { using: false }` to lower `using` and `await using` in functions, blocks, supported loops and [ES modules](test/module-resources53.test.mjs). Module imports and exports stay at the top level. [Async lowering](test/async-resources53.test.mjs) also handles resource scopes it moves into generators. Resources close in reverse order on normal and abrupt exits. Generated code needs lexical bindings and standard built-ins. ES5 resource lowering remains unsupported.
- With `bundle: true` and `format: 'esm'`, the linker supports top-level `await` in [independent dependencies, cycles and dynamic imports](test/async-link54.test.mjs). Split async graphs emit a native ES module per input. Mixing these graphs with CommonJS, CSS or data modules has limits. Synchronous `require` cannot load an async dependency, even through a re-export.
- The linker preserves [deferred and source phase imports](test/phase-link54.test.mjs) for external modules in ESM output. The runtime must support the requested phase. Without bundling, [injected re-exports](test/inject-forward54.test.mjs) can forward a string export name from a package.
- [Object rest lowering](test/rest-bindings54.test.mjs) supports default parameters, catch bindings and loop heads. A [computed key in a variable declaration](test/object68.test.mjs) is evaluated once. The remaining properties come from the original input even if evaluating the key reassigns the source variable. Generator parameters and some nested patterns remain unsupported.
- Use `supported: { 'for-await': false }` to lower asynchronous iteration independently of [async generator syntax](test/async68.test.mjs).
- A TypeScript [export assignment](test/export68.test.mjs) can refer to a local named `module`. If the binding needs renaming in a dynamic scope, compilation can fail to avoid changing what `eval` reads.
- With `platform: 'node'`, bundles leave built-ins external. Use `node-colon-prefix-import` and `node-colon-prefix-require` in `supported` to override the target defaults. Unknown names and modules such as `node:test` keep the prefix so that an old runtime cannot resolve them to a package of the same name. [Node module tests](test/node-modules36.test.mjs) also exercise dynamic imports lowered to host loads.
- A literal `require` in a `try` block can fall back to a host call if lookup fails. A required call elsewhere in the same file still needs to resolve. Errors from plugins and from an existing dependency still fail the build. See the [optional dependency tests](test/optional-require33.test.mjs).
- The [binary loader](test/bytes67.test.mjs) returns a `Uint8Array` with an exact-length buffer. It uses `Uint8Array.fromBase64` when all explicit targets support it. Override detection with `supported: { 'from-base64': true }` or `false`. Without a target or override, executable builds use a portable byte array.
- Standalone JS and TS transforms now default to ASCII escapes for strings and identifiers. Use `charset: "utf8"` for literal Unicode. Regular expressions and tagged template raw strings retain their original characters. For browser output, tagged templates with a literal `</script>` or `<!--` use [cached template objects](test/template42.test.mjs) to preserve raw strings. Node and neutral targets skip this rewrite by default. Escaping does not cover all syntax. Use a separate script file when embedding generated code in HTML.
- Browser targets select vendor prefixes for 33 CSS properties. For example, `target: 'safari16'` adds `-webkit-user-select` before `user-select`. The `local-css` loader reports invalid `composes` selectors at their original locations. When composed classes set the same property in different files, `undefined-composes-from` points to the conflicting declarations.
- Use `supported: { "color-functions": false }` for sRGB output from static `lab()`, `lch()`, `oklab()`, `oklch()` and selected `color()` values. An out-of-gamut color can generate a fallback before the original declaration. Dynamic channels and custom properties stay intact.
- Use `supported: { "gradient-interpolation": false }` to approximate supported static gradients with sRGB stops. The compiler handles selected hue paths and transition hints. Dynamic colors and positions that require layout can leave the original gradient in the output.
- A nested selector inside `:has()` can reference a complex parent. If an equivalent shadow selector cannot be expressed for the target, the compiler preserves the affected nested rule and reports `unsupported-css-nesting`. Review this warning before shipping to browsers without nesting support.
- In **CSS nesting**, switch the browser between Chrome 55, 100 and 120. The compiler uses browser targets for nested rules, media ranges, `inset`, alpha hex colors and selected color functions. Use `supported: { nesting: false }` to request just nesting lowering. Some gradient and wide-gamut conversions remain open. When expanding a parent list would change specificity, the compiler can retain `:is()` and emit `unsupported-css-nesting` for older targets.
- The CSS loader handles scope preludes, nested rules, keyframes, custom properties, media and support queries, math expressions and URLs. Syntax minification simplifies supported `calc()` expressions and retains unresolved variables and mixed units where needed. Use `charset: "ascii"` to escape non-ASCII CSS text. At EOF, unfinished CSS blocks and functions retain their values and produce a warning with source locations. An unterminated comment raises a syntax error with the recovered CSS in `partialCode`. Some mismatched delimiters still stop compilation.
- `logOverride` can silence or promote supported warnings in `transform` and `build`. Supported keys include `css-syntax-error`, `invalid-@layer`, `unsupported-@namespace`, `unsupported-css-property`, `impossible-typeof`, `class-name-will-throw`, `assign-to-constant`, `assert-to-with`, `empty-glob`, `confusing-typescript-cast`, `semicolon-after-return`, `unsupported-require-call`, `equals-nan` and `bigint`. The CLI accepts `--log-override:duplicate-object-key=error` and `--log-level=silent`. Silent errors still set a nonzero exit code. A promoted error keeps its original location, notes and suggestion. Fatal syntax errors still abort compilation.
- Formatted output is the default. Compact printing removes unnecessary whitespace and many comments. Some license comments may be removed. Preserve required notices separately. `preserveFormatting: true` keeps original JS spacing where possible and preserves CSS source text. JS, TS, JSX, TSX, JSON and CSS loaders support source maps with `sourcemap: true`, `"external"`, `"inline"` or `"both"`.
- With `bundle: true`, static [ES module namespaces](test/namespace44.test.mjs) share live reads across imports and re-exports. Runtimes with Proxy and Symbol support sorted keys, the module tag and data descriptors that reflect the current value. Without Proxy the fallback uses read-only accessors and ordinary integer key order. Runtime star exports from CommonJS or external modules still have separate interop behavior.
- `build` accepts `stdin`, disk entries in Node.js or a virtual file map with one or more entry points. Relative modules may omit extensions and use directory indexes. Named, namespace, default, side-effect imports and re-exports are supported. CSS side effects produce an additional style file. By default each entry has its own bundle. With `splitting: true`, ESM builds require `outdir` and can emit shared chunks and lazy entry points. Choose `esm`, `cjs` or `iife` via `format`. Mutable CommonJS exports use getters. Isolated ESM entries and supported lazy chunks retain live exports. Some imports, complex entry re-exports and modules exporting `then` still have limitations.
- With `external: ['lib', './src/assets/*']`, the package and its subpaths stay external. File patterns also match paths resolved from the working directory. A file matched after resolution gets a path relative to the output JS or CSS file. An exact match on the original import string keeps that spelling. See the [resolver tests](test/externals40.test.mjs).
- Static ES module bundles can share a scope when their dependency graph is acyclic and bindings are unambiguous. Re-exports follow the defining declaration. The [linker](test/scope40.test.mjs) can share plain namespace reads and rename conflicting locals with simple initializers. Other graphs can still require module wrappers. CSS bundles resolve file URLs per output and handle cyclic imports. Complex conditional layers and renaming external `composes` paths remain incomplete.
- `pure` marks calls such as `pure: ['trace']` for removal when the value is unused. Arguments with observable effects still run. `ignoreAnnotations` disables purity annotations and package side-effect hints. These options also accept `--pure:trace` and `--ignore-annotations` in the CLI.
- The [scope linker](test/reexport83.test.mjs) retains live external re-exports. [Injected files](test/inject83.test.mjs) can forward external names without loading the target in pass-through builds. [Source maps](test/maps83.test.mjs) cover selected flat text imports and empty modules when the linker can verify all generated positions.
- [Drop labels](test/drop-labels82.test.mjs) with `dropLabels: ['TRACE']` or `--drop-labels=TRACE`. A removed statement no longer pulls in dependencies, including automatic JSX helpers. Preserved JSX still disallows `define` and `drop`.
- [Script and stylesheet outputs](test/names82.test.mjs) can use separate extensions and content hashes. Use the JS output's `cssBundle` in the metafile to find its stylesheet. Each entry includes styles reachable through dynamic imports. See the [empty and copy loader tests](test/loading82.test.mjs) and [file examples](test/imports65.test.mjs).
- [Builds and the CLI](test/legal81.test.mjs) support `legalComments` and `--legal-comments=` with `inline`, `none`, `eof`, `linked` and `external`. Bundles default to `eof`. Other builds default to `inline`. With an output path, `linked` adds a reference to a sibling `.LEGAL.txt` file and `external` writes that file without adding a reference. Shared chunks and stylesheets collect their own notices.
- [Preserved JSX](test/jsx81.test.mjs) retains comments in child expressions. The linker handles [named decorator imports](test/ts81.test.mjs) and [constant reads in object shorthand](test/props81.test.mjs).
- JavaScript and CSS transforms support `legalComments` modes `inline`, `eof`, `external` and `none`. Read the returned `legalComments` string in external mode. JavaScript extraction requires ordinary printed output without source maps or preserved JSX. The `inline-style` and `inline-script` overrides control closing tag protection in CSS and ordinary JS strings.
- Standalone CSS transforms default to ASCII escapes and terminate nonempty output with a newline, including compact CSS. Use `charset: 'utf8'` for Unicode text. Original formatting mode preserves the source.
- Explicit `format: 'esm'` can emit named and namespace re-exports as static imports and a sorted export list. The linker can share a scope with static JSON, text and file imports. File URLs retain query strings and fragments. JS data URLs choose between percent encoding and base64. CSS assets still use base64.
- [Namespace re-exports](docs/parser-specs.md#namespace-exports-and-unused-expressions) can use a namespace import and local export for targets before ES2020. Tree shaking assumes standard built-ins when removing unused `Symbol` calls with literal arguments. It preserves the asynchronous disposal step for `await using` even when the initializer is null.
- [Static re-exports](docs/parser-specs.md#live-re-exports-and-json-namespace-access) can keep external ESM bindings live through intermediate modules. A named IIFE publishes its result after successful evaluation and keeps internal namespaces separate. A chain of re-exports can load a CommonJS leaf once while forwarding live properties.
- In project bundles, a static JSON namespace read such as `icons["arrow-left"]` can omit unused keys. A dynamic read keeps the namespace. `import { item } from "./data.json"` can omit unused top-level properties. If the default object is also used, its `item` property initially shares the same value. A file imported `with { type: "json" }` has only a default export. The built-in file loader also accepts `type: "text"` and `type: "bytes"`. Plugins can handle custom attributes. Non-bundled JSON and text entries default to CommonJS.
- Under `node_modules`, extension probing prefers JavaScript over TypeScript. A final slash, `.` or `..` selects a directory. Repeated entries or assets may share an output path when the contents match byte for byte.
- The project linker recognizes `sideEffects: false` and package-relative `sideEffects` arrays. It validates JavaScript imports before pruning unread bindings. TypeScript can omit unused imports before resolution. A `file` import yields a URL, while `copy` retains a runtime module reference. The output directory holds the asset, and nested entries use relative paths unless a public path is set.
- The file and plugin linker uses Rattle request records for static imports, import attributes, literal `require`, dynamic import, CSS `@import` and `url()`. It preserves separate module identities for namespaces, suffixes and attribute sets. The JS host joins native JS/TS source mappings across module wrappers. Bundles can compose [flat input maps](test/input-maps70.test.mjs) from a trailing `sourceMappingURL` that uses a JSON data URL or a relative path in the working directory. The linker never downloads a map or opens individual original source files listed in it. [Plain CSS maps](docs/parser-specs.md#css-source-maps-and-javascript-output) track selectors, declarations and values across local imports and rewritten URLs. Generated wrappers, hoisted external imports and file labels can be unmapped. [Bundled TSX, CSS Modules and JSON](test/compat84.test.mjs) retain authored source positions. Target-specific CSS nesting expansion, value lowering and prefix insertion reject map requests when the rewrite would invalidate recorded positions. Plugin filters use JavaScript regular expressions with checks for several unsupported Go patterns. Async plugins cannot run in `buildSync`.
- The project resolver accepts `#/` package imports. HTTP, HTTPS and protocol-relative URLs stay external. Imports with `data:` URLs can supply `text/javascript`, `application/json` or `text/css` content. Other media types stay external. The built-in data URL loader has no local directory and cannot import files from disk.
- File builds support common `package.json` fields, including package imports, conditional and wildcard exports, directory mappings with trailing slashes, browser mappings and entry fields. Browser maps can redirect or disable package and file imports. Circular remappings fail with a diagnostic. Options include `alias`, `mainFields`, `conditions`, `platform`, `packages`, `nodePaths` and `external`. Pass `bundle: true` to select this resolver explicitly for a virtual file map. The original virtual linker still handles simple relative graphs. CommonJS interoperability includes literal `module.require`, namespace getters, re-exports and caching. Full Node.js resolution and cyclic ESM initialization remain open.
- For `transform`, `banner` and `footer` are strings. For `build`, they are objects keyed by `js` or `css`. Binary inputs can be loaded as `binary`, `dataurl` or `base64`. The `file` loader uses content-based names and supports `assetNames` with `[name]`, `[hash]`, `[ext]` and a separate `publicPath`.
- Standalone `transform` accepts `format: 'cjs'` and `format: 'iife'`. External static imports become runtime `require` calls. IIFE output can assign to a `globalName` identifier or a path of literal properties. The compiler rejects executable fragments and prototype traversal in these paths. `keepNames` preserves inferred names on supported function and class transformations. Module format conversion cannot currently preserve source positions.
- `treeShaking` defaults to true for bundles and IIFE transforms, and false for other transforms. The Rattle pass follows references to selected exports. It conservatively keeps calls, property reads and classes. Direct eval, preserved JSX and large inputs can disable pruning.
- `transformSync` and `buildSync` use the same module. Use Node.js 22.22 or initialize with an async call first. `stop()` drops the shared compiled module. Each request has isolated Wasm memory.
- The parser handles the deferred and source phase import proposals. The `import-defer` and `import-source` switches in `supported` control target diagnostics. Bundling requires external targets and ESM output.
- When converting an ES module to CommonJS or an IIFE, ordinary imported bindings now read the dependency on each use. Quoted names such as `"a b"`, `""` and `"*"` also work across re-exports. Direct `eval` still sees a snapshot.
- In a bundle, imports between regular ES modules now read live bindings without requiring code splitting. You can call a hoisted function through a cycle and observe subsequent writes. An ES module that throws during evaluation keeps that error for later imports. A failed CommonJS require can retry. Direct `eval` still uses snapshots of imports and some entry exports remain snapshots.
- [Identifier minification](test/minify70.test.mjs) can reuse names across sibling scopes while preserving import aliases, private members and bindings used by direct eval. A bundled [BigInt literal](test/bigint70.test.mjs) can use `globalThis.BigInt` when a local name hides the constructor. The runtime must provide it.
- Source files are limited to 256 KiB each. Unicode identifiers use the Unicode 17.0 tables. Some escaped keywords and module names are unsupported. Complete target lowering, identifier mangling, complete TS/JSX and CSS parsing, live bindings, general circular dependencies, full plugin compatibility and many esbuild options remain open. Unsupported constructs may be rejected or change meaning. Do not use the compiler to validate untrusted code.

### Control output line lengths

Use `lineLimit: 80` or `--line-limit=80` for a soft limit on JS and CSS output. Zero disables wrapping. The printer keeps long tokens intact where a line break could change the program. Preserved JSX currently skips wrapping. See [line limits and CSS maps](docs/parser-specs.md#relational-expressions-jsx-and-line-limits) for details.

## CLI

```sh
node bin/rattlebuild.mjs app.ts --define:DEBUG=false --drop:debugger --minify-syntax
printf 'const n: number = 42' | node bin/rattlebuild.mjs --loader=ts --minify
printf 'if (ready) run(6 * 7);' | node bin/rattlebuild.mjs --minify-syntax
printf 'function read(x) { return x?.n ?? 42 }' | node bin/rattlebuild.mjs --target=es2015
printf '<div>Hello</div>' | node bin/rattlebuild.mjs --loader=jsx --jsx=automatic
node bin/rattlebuild.mjs main.ts --bundle --format=esm --outfile=out/app.js --analyze
node bin/rattlebuild.mjs app.ts worker.ts --bundle --platform=node --conditions=development --outdir=out --out-extension:.js=.cjs --sourcemap
node bin/rattlebuild.mjs input.ts --format=cjs --keep-names --tsconfig-raw='{"compilerOptions":{"useDefineForClassFields":false}}'
```

Use `--analyze` with an entry file or `--bundle` to print output sizes to stderr. `--analyze=verbose` also shows import paths. Both work with `--metafile=graph.json`. An invalid flag or a compilation error leaves previous outputs in place.

Assignments to a constant, including a class name inside its own body, can produce an `assign-to-constant` warning during transformation and a build error during bundling. `logOverride` also supports `assign-to-import`, `call-import-namespace`, `direct-eval` and `import-is-undefined`. The [diagnostic tests](test/cli-diagnostics56.test.mjs) cover CLI output and source positions.

The CLI reads stdin or one or more entry files. Use `--outdir` for multiple entries. CLI dependency reads, including package metadata and symlink targets, are restricted to the working directory. File builds normally identify modules by their resolved paths. `--preserve-symlinks` or `preserveSymlinks: true` keeps separate identities for distinct link paths and resolves dependencies from those paths. The CLI searches in-root `NODE_PATH` directories after local packages. Neither flag nor environment variable relaxes the CLI read boundary. The CLI stages outputs before replacing existing files. Neither the CLI nor the API runs the compiled output.

## Compatibility tests

[Upstream compatibility](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml) runs separately from the project smoke tests. The [pinned esbuild corpus](test/upstream/) contains the entire v0.28.2 source tree, including every tracked test and snapshot. The runner executes the original JS API, plugin and CLI assertions and compares extracted Go literals and 1,068 Unix bundler cases, including failures and warnings. The latest [Linux results](test/upstream/README.md#esbuild-0282-compatibility-update) cover one full run of 16,828 checks with 16,819 passes and 9 failures. All six previously failing linking, property mangling and TypeScript cases passed. The [dev.82 baseline](test/upstream/README.md#v030-dev82-linux-test-run) remains unchanged. Other suites are pending. **Full compatibility remains open.** The strict job fails until both lists are empty. Before publishing from the repository, `npm run prepublishOnly` runs the strict size check, project tests, full upstream command and Linux baseline comparison. A failure stops the normal npm publish lifecycle. See the [runner instructions](test/upstream/README.md) for the coverage boundaries.

## Build from source

Browser transforms only need the two runtime files above. The [compiler workflow](https://github.com/renaesop/rattlebuild/actions/workflows/compiler.yml) can build a branch on Ubuntu and optionally compare it with the last Linux baseline. The strict upstream workflow remains separate. Rebuilding requires x86-64 Linux with AVX2, Git, Bash, tar, Node.js and npm.

### Use a locally bootstrapped Rattle compiler

This route skips `npm run setup`. It uses [Anthropic's bootstrap](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/README.md#building-from-source) and builds the [community Wasm backend](https://github.com/mikamika06/rattle-wasm/blob/f96a367f10e12a466566d5af5021a575fe243e32/docs/BUILDING.md) from source. It downloads neither a prebuilt Rattle compiler nor a prebuilt rattle-wasm. The official bootstrap needs rustup, the GNU command-line tools, Bash 4.4 or newer and network access. Upstream estimates four to six hours on 12 cores with 32 GiB of memory.

Start at the root of this checkout on x86-64 Linux with AVX2. Use fresh sibling directories. Review the pinned sources before executing them.

```sh
git clone https://github.com/anthropics/rattle.git ../rattle
git -C ../rattle checkout --detach 3237c1496bb7566637d2bacf51c67d8c984d4e56
git clone https://github.com/mikamika06/rattle-wasm.git ../rattle-wasm
git -C ../rattle-wasm checkout --detach f96a367f10e12a466566d5af5021a575fe243e32

(cd ../rattle/antt && rustup target add x86_64-unknown-linux-musl)
(cd ../rattle/rattle && ./bootstrap.sh)
npm ci --ignore-scripts
npm run build:local -- ../rattle/rattle ../rattle-wasm
npm test
git diff --exit-code -- dist/rattlebuild.wasm
```

If you already have these checkouts and a finished bootstrap, start at `npm ci`. Keep `build/stage5` alongside `build/rattle`. [The local build](scripts/build-local.sh) checks the two revisions and compares the compiler with the stage 5 executable. It uses the local stage files, extracts the backend sources from the pinned Git commit, builds the backend and regenerates library and project MIR in a fresh temporary directory. A missing or mismatched input stops the build. There is no fallback to downloaded compilers. You must trust your own bootstrap and its stage files. Revision checks cannot establish their provenance.

The [local build tests](test/local-build.test.mjs) simulate missing inputs, revision mismatches, modified sources and a failed optimization. To verify an actual bootstrap, run the commands above and check the final Git diff. Development CI uses the prebuilt tools below.

Both routes use the Binaryen npm package for optimization. The Wasm backend is a separate community project and its output is unverified.

### Use pinned community binaries

The development CI uses this faster path. It downloads a third-party compiler. It also needs curl, zstd and sha256sum.

```sh
npm ci --ignore-scripts
npm run setup
npm run build
npm test
npm run size
```

[Setup](scripts/toolchain.sh) checks out the standard library at [3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle), downloads the [community bootstrap](https://github.com/CS21B043/rattle-bench/releases/tag/rattle-3237c1496) and verifies the compiler and the [archived rattle-wasm v0.1.0 backend](tools/) against pinned SHA-256 digests. Review the sources before running these third-party tools. Use an isolated build environment.

[Compilation](scripts/compile.sh) uses `rattle mir` on the Rust dialect of Rattle, lowers MIR with the community backend, then runs [Binaryen](scripts/optimize.mjs) with size optimization, bounded inlining and constant hoisting. The most frequently referenced functions retain one-byte indices while remaining definitions are grouped by name for compression. The build validates the resulting Wasm before replacing the previous module. The pre-generated identifier table can be refreshed separately with `node scripts/unicode.mjs` on a Node build using Unicode 17.0. The Wasm backend is unverified. The build has no esbuild-wasm dependency.

## License

[MIT](LICENSE) for Rattlebuild's original code. See [NOTICE](NOTICE) and [licenses](licenses/) for the upstream components.
