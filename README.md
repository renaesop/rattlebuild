# Rattlebuild

[![CI](https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml/badge.svg)](https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml)
[Playground](https://renaesop.github.io/rattlebuild/) · [Releases](https://github.com/renaesop/rattlebuild/releases) · [中文](README.zh-CN.md)

A small JavaScript and TypeScript transformer for the browser and Node.js. The lexer, parser, type erasure, module records and printer are written in [Rattle](https://github.com/anthropics/rattle) and compiled to WebAssembly. A small JavaScript host loads the module and links virtual files.

**112.5 KiB of Wasm** plus a JavaScript module. No runtime packages, worker, filesystem or server-side compilation required. The API is inspired by [esbuild](https://esbuild.github.io/api/). This experimental implementation covers a [subset](#scope) of its behavior.

## Try it

Use Node.js 20 or newer. The repository includes the compiled module.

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

Measured in bytes against the npm package `esbuild-wasm@0.28.2` with Node.js 22.22.0. Both browser totals include the Wasm file and the JavaScript needed to load it. Gzip level 9 is applied to each file separately.

| Payload | Rattlebuild 0.1.0 | esbuild-wasm 0.28.2 |
| --- | ---: | ---: |
| Wasm | 115,172 | 13,978,850 |
| Wasm, gzip | 47,011 | 3,726,180 |
| Wasm + JS | 122,442 | 14,032,885 |
| Wasm + JS, gzip | 49,624 | 3,741,507 |

Rattlebuild's Wasm is **99.18% smaller** in this comparison. The difference reflects a much narrower feature set. These numbers measure download size only. They say nothing about speed, peak memory or full esbuild compatibility.

Reproduce with `npm ci --ignore-scripts && npm run size`. The [script](scripts/size.mjs) compares our unminified `index.mjs` with esbuild's published `lib/browser.min.js`. CI caps the module at 128 KiB and the gzipped module plus host at 56 KiB.

## Scope

- `transform(source, { loader, minify })` defaults to `js` and `false`. Supports common expressions, arrays, objects, arrow functions, declarations, conditionals, basic loops and static imports. TypeScript support includes simple annotations, type aliases, interfaces, type-only imports and some `as` assertions. No type checking.
- `minify: true` removes comments and unnecessary spaces and preserves token boundaries. It also removes license comments. Keep required notices separately. No identifier renaming, constant folding or tree shaking.
- `build({ files, entryPoints, minify })` takes one virtual entry point and resolves explicit relative `.js` and `.ts` paths. Use named imports, side-effect imports and stable named `const` or function exports. Output is a single ES module. Bindings are snapshots. Cycles, live updates, default exports, re-exports, dynamic imports, external packages and plugins are outside the bundler's scope.
- Input is limited to 256 KiB of UTF-8 per file. Use ASCII identifiers. JSX, decorators, classes, regex literals, template interpolation, complex TS types, source maps and target lowering are outside this release.
- Use well-formed source inside this subset. Some unsupported forms throw, others may pass through or change meaning. This is an experimental compiler with no formal correctness proof. Do not use it to validate untrusted code.

## Build from source

The portable runtime only needs the two files above. Rebuilding requires x86-64 Linux with AVX2, Git, Bash, curl, tar, zstd, sha256sum, Node.js and npm.

```sh
npm ci --ignore-scripts
npm run setup
npm run build
npm test
npm run size
```

[Setup](scripts/toolchain.sh) checks out the standard library at [3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle), downloads the [community bootstrap](https://github.com/CS21B043/rattle-bench/releases/tag/rattle-3237c1496) and [rattle-wasm v0.1.0](https://github.com/mikamika06/rattle-wasm/releases/tag/v0.1.0), and checks pinned SHA-256 digests. Review the sources before running these third-party tools. Use an isolated build environment.

[Compilation](scripts/compile.sh) uses `rattle mir` on the Rust dialect of Rattle, lowers MIR with the community backend, then runs Binaryen's `wasm-opt -Oz`. The Wasm backend is unverified. esbuild-wasm is used only for tests and size measurements.

## License

[MIT](LICENSE) for Rattlebuild's original code. See [NOTICE](NOTICE) and [licenses](licenses/) for the upstream components.
