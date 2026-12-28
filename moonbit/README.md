# Rattlebuild · MoonBit syntax compiler and ES module linker

**独立编译入口**　[syntax/](syntax/) 用 MoonBit 直接读取 JS、TS、JSX、TSX 源码子集。扫描、类型擦除、空值合并降级、JSX 生成、导入定位与模块链接全程不调用 Rattle 或 WebAssembly。可单独编译成原生程序。Node 只用于对照执行，浏览器预览使用同一套 MoonBit 源码编译出的 JavaScript。下面的完整兼容路径仍调用原编译器。

在本目录用 MoonBit 工具链和 Node 22.22 以上版本复现，无需安装 npm 包。

~~~sh
moon test --target all
moon build --target js,native --release
node syntax/proof.mjs
node syntax/preview.mjs Ticket.html
~~~

打开新生成的 `Ticket.html`，切换儿童票价，核对三个文件的源码、输出及实际票价。也可以直接[用原生程序输入自己的源码](syntax/README.md)。范围、限制和测试方法见该页。实现、文档和测试使用 OpenAI Codex 辅助。

## Original full-syntax adapter and linker

**完整兼容路径**　[MoonBit 会话](session.mbt)控制可达模块的读取和链接顺序，[依赖图](graph.mbt)处理路径与输出，[导入绑定](bindings.mbt)和[样式](styles.mbt)处理模块引用。Node 和浏览器共用这套链接逻辑。TS 和 JSX 转换由主库的 Wasm 编译器负责，宿主缓存已转换的模块。

在仓库根目录用 Node.js 22.22 或更高版本执行 `node benchmark/moonbit.mjs`，无需安装 npm 包或 MoonBit 工具链。它会实际运行 65 个文件生成的 ES 模块，核对首次、重复、单文件修改、全改和恢复五种结果。

在一次 [macOS ARM64 测试](arm64-sample.json)中，重新构建的中位数为 **38.325 ms**，只改 Card1 后复用会话为 **2.095 ms**，相差 **18.29 倍**。这是同一套代码在预热进程中的比较。两组均排除写盘及执行时间。不同机器和项目的结果会变化。

连续编辑时，每个编辑器只保留上次成功构建中可达模块的输入和输出。输入完全一致时可省去解析，输出的路径、代码、引用和加载方式全部一致时可复用序列化结果。每次仍按当前文件列表重新解析依赖。可以在上面的示例中加入同名的不同扩展名文件，检查歧义提示，再删掉它验证恢复。

For repeated edits, keep one `context()` per project. It retains the last successful graph’s input packets and encoded files in memory. Each build resolves dependencies again, including after a file is added or removed. Small projects may see little benefit. The single-file benchmark above measures warm edits against full rebuilds within one version.

## 用浏览器离线试用

在 `moonbit/` 目录执行以下命令，用 Python 3.10 或更高版本即可。输出路径需为新文件。

~~~sh
python3 -I -S offline.py --portable ../Rattlebuild.html
~~~

从仓库根目录也可以直接运行 `python3 -I -S moonbit/offline.py --portable Rattlebuild.html`。脚本按自身位置读取源码，输出路径相对于执行命令的目录。

双击打开生成的 HTML，选择「AI 生成的 JSX」，切到 `Draft.jsx`。未引用时右侧会说明没有生成模块。切回 `Status.jsx`，在首行加上 `import './Draft.jsx'` 后再构建，检查是否定位到草稿第 2 行。删掉引用后再次构建，可以下载结果。

The offline page uses the checked-in MoonBit linker, JS lexer and Wasm compiler.
No package installation or server is needed. The packer checks the pinned linker
sources and output hashes. Run `python3 -I -S test_portable_html.py` to check
the packer. To rebuild the linker from source, follow the steps below.
OpenAI Codex assisted with these changes and tests.

## 仅用 MoonBit 复现

在本目录用带标准库的 MoonBit SDK 运行下列命令。默认目标无需 Node 或 npm。

~~~sh
moon run cmd/verify
moon test
~~~

第一个例子按需链接结算页和延迟加载的收据。第二个例子将 JSX 运行时和中文标签映射到本地模块，跳过未完成的草稿。输入保留仓库示例转换后的源码和导入位置，依赖图、文件名和输出代码均在运行时生成。运行 `moon run cmd/verify -- --json` 可查看结果。

也可传入自己的小型模块图。以下示例使用 POSIX shell，在不执行代码的情况下输出两个模块、改写后的导入和未使用的文件。将 `./x` 改成 `./z` 并同步更新 spec，可检验依赖缺失时的非零退出状态。

~~~sh
moon run cmd/verify -- --link '{"roots":["main.js"],"files":[{"path":"main.js","code":"import \"./x\"","refs":[{"lo":8,"hi":11,"spec":"./x","deferred":false}]},{"path":"x.js","code":"export default 42","refs":[]},{"path":"draft.js","code":"","refs":[]}]}'
~~~

Use already transformed modules. Offsets are zero-based UTF-16 code units excluding the quotes, with an exclusive end. The batch interface handles relative imports. The browser and Node adapters handle TS/JSX transformation and extract references. Pass only small, non-sensitive data on the command line. The samples and tests were prepared with OpenAI Codex.

## Run the portable linker

From a clean repository checkout, run `node benchmark/moonbit.mjs` with Node.js 22.22 or newer.
The [benchmark](../benchmark/moonbit.mjs) compares every incremental result with a fresh build and executes five versions of the TSX example in separate directories. It alternates the order of the two builds, discards two warm-up pairs and reports nine pairs of in-memory timings. The [platform check](../benchmark/platform.mjs) also records the host and compiler hashes. The RISE hardware job compares the five ESM outputs against Linux x64. The three host trials run separately from the nine linker pairs.

The graph implementation uses only MoonBit core. The main package has zero npm runtime dependencies.
The Node adapter uses one third-party package, es-module-lexer. The [portable entry](portable.mjs) loads its JavaScript distribution and the compiled MoonBit JS target from this checkout. It needs no package installation. See [notices](portable/NOTICES.txt) and [build hashes](portable/manifest.json).

To regenerate those modules, use the toolchain versions in the manifest, set `MOON_HOME` to your MoonBit installation and run the following from the repository root.

~~~sh
npm ci --ignore-scripts
npm ci --prefix moonbit --ignore-scripts
node moonbit/make-portable.mjs
node --test moonbit/portable.test.mjs
node benchmark/moonbit.mjs
~~~

## Test the native graph linker

With Node.js 22.22+, a POSIX C compiler and the MoonBit SDK pinned in
`moonbit/portable/manifest.json`, set `MOON_HOME` and run from the repository root.

~~~sh
node moonbit/check-native.mjs
~~~

This test needs no npm install. It builds the native static library, compiles a
small C host and compares its output with both JS entry points on the 65-file
TSX example. Node executes each linked result and checks its numeric value.
The C host sees transformed modules and import offsets. The TSX front end
and JS runtime remain separate. The native library exports `rattlebuild_link`
to avoid the POSIX `link` symbol. Session closures stay inside MoonBit on
Native. The JS adapter still exports the same functions. Tested on macOS arm64.
OpenAI Codex assisted with the change and tests.

## Try an offline handoff

The browser can export a ZIP of emitted ES modules. Select one of the
three built-in examples, download its ZIP and extract it into an empty
directory. For an unchanged example in its default mode, inspect the
modules and run `node demo.mjs` there with Node 22.22 or newer. No npm
install or local server is required for those examples.

| Example | Output |
| --- | --- |
| Settlement page | `42 USD 42.00` |
| JSX with the embedded runtime | `section 待处理 3` |
| Store and admin | `42 CNY 42 购物帮助` |

The linker decides reachability, module names, entry order and rewrites.
The browser writes ZIP records with stored bytes, a fixed date and CRC-32.
The module files and manifest follow the Node emitter. A manifest includes
source paths, even filenames of omitted drafts. The ZIP skips their bodies.
Inspect the generated code before sharing it. Imports marked external still
need the original host and a stylesheet may need a DOM. The editor neither
runs nor uploads the input. Local projects, modified sources and the React
host and classic JSX options do not get a demo runner. Consult the manifest's
`entries` array instead. JSON export remains available for raw build results.

Run `node --test linked-zip.test.mjs` for writer tests. The offline
browser test also compares downloaded modules with the source build.

## Edit a draft in the browser

A browser editor can have a working entry point and a half-written JSX component open at the same time. This experimental linker lets the working entry build. When it imports the draft, the compiler reports the draft's filename and line. Fix the draft and rebuild in the same session.

在浏览器里打开 JSX 示例，点击构建。页面会跳过未引用的 `Draft.jsx`。在入口开头加入 `import './Draft.jsx'` 后再次构建，可定位到草稿的第二行。删掉这行导入，构建即可恢复。示例只显示编译结果，不执行编辑器里的代码。

## Try it

Run from `moonbit/` in a Rattlebuild checkout. Tested with MoonBit CLI 0.1.20261218, Node.js 24.20.0 and Python 3.12. This directory has its own npm lockfile.

~~~sh
npm ci --ignore-scripts
moon build --target js --release
python3 serve.py
~~~

Open the printed loopback URL. The playground loads the compiler and samples on startup. All three examples then work offline in that tab. The server exposes an explicit file list. Keep it on loopback.

To create a native ESM directory from a trusted fixture, choose a new output directory.

~~~sh
node build.mjs example.json demo-out
node --input-type=module -e "import manifest from './demo-out/manifest.json' with {type:'json'}; const {due,receipt}=await import('./demo-out/'+manifest.entry); console.log(due,(await receipt()).format([12,30]))"
~~~

Expected output is `42 USD 42.00`. The output manifest records which module is deferred and which file is unused.

## How it works

1. The host passes names and entry points to a MoonBit session. MoonBit validates paths and requests one reachable module at a time. Unused files need valid names, but their contents are never read by the compiler.
2. Rattlebuild's existing WebAssembly transform handles TS and JSX. The host uses es-module-lexer to get import offsets in UTF-16 code units. The MoonBit resolver checks those spans and resolves relative specifiers against the virtual file map.
3. The linker emits one module per reachable source. It computes the static closure across all entry points. A file that can load both statically and dynamically counts as initial. The JS runtime supplies live bindings, evaluation order and cycles.
4. In Node.js, keep the function returned by `context()` from `build.mjs` across rebuilds. It reuses transformed code and offsets for an exact filename, source text and JSX mode match. Every build rechecks graph resolution to detect deletions and new ambiguities. Only successful builds replace the cache.

For code-only edits, the MoonBit editor can reuse the encoded routing metadata
from the last successful build. It still resolves every import. Reuse requires
the same entries, ordered route witnesses and depths, omitted files and host
imports. Each emitted file is checked independently. The one-shot linker
continues to encode the entire result and serves as a test oracle.

Use normalized ASCII paths, plain relative string literals and `.js`, `.mjs`, `.ts`, `.jsx` or `.tsx` files. General package lookup, computed imports, import attributes, CSS modules, source maps and single-file bundling are outside the prototype. The lexer is not a JavaScript syntax checker. Never execute output from untrusted inputs.

Dynamic imports accept a literal path and an optional trailing comma.
The linker rejects a second argument (including import attributes) before
emitting files. It also rejects `import.meta` and computed imports.
Run `node --test imports.test.mjs` to exercise the portable adapter.

## Link component folders and TypeScript source files

For a local import such as `export { Panel } from './ui'`, the linker
checks the exact name, then looks for a single file with a supported script
extension. If both checks miss and the last path segment has no dot, it
looks for a single `ui/index` with one of those extensions. Write `./ui`,
without a trailing slash. A direct file wins over a directory.

When an unresolved relative import ends in `.js`, MoonBit also tries a
`.ts` or `.tsx` source with the same stem. For example, `./ui/index.js`
can refer to `ui/index.tsx`. Two matches in one step produce an error
with the conflicting names. Use the exact path to disambiguate. This
fallback skips `.d.js` requests. The new rules leave `?raw`, host packages
and explicit aliases alone. There is no filesystem lookup or package
installation. Run `node --test resolution.test.mjs` after the JS build to
check a live edit that adds and then removes a conflicting module.

## Plain stylesheets

Use `import './styles.css'` from a script. MoonBit links the sheet at the import position. Loading the emitted ESM in a browser appends a style element when the sheet is first evaluated. Shared imports evaluate once per module URL. A stylesheet imported by a lazy component stays lazy. In Node, importing that same file without a document has no DOM effect. The editor only shows the generated code.

Styles are passed through as text. Keep styles self-contained. The linker does not copy assets, rewrite URLs or resolve CSS imports. The browser resolves resource URLs against the host document if you run the output. CSS bindings, direct dynamic imports of sheets, CSS module files and CSS roots are unsupported. Use a trusted host with an appropriate style policy.

## Choose how JSX is linked

In the playground, open AI 生成的 JSX. Select 自动引入本地运行时 for a self-contained example, 接入宿主 React for a host with React installed, or 传统模式 to see the classic transform. The playground shows generated code without executing it.

- The default API mode is classic. The host needs to provide React or the source must import it explicitly. Setting jsx to automatic lets Rattlebuild emit the runtime import.
- The imports object maps exact bare names to complete virtual filenames. In card.json, both react and react/jsx-runtime map to ui/tree.js, a tiny fixture that constructs plain data. It cannot render a DOM or run React hooks.
- The external array names exact modules supplied by the host. MoonBit preserves their specifiers in the output and lists only used names in the manifest. Local links and route depths cover the virtual input files. The host resolves external dependencies when it loads the emitted files.
- Each specifier has one owner. Relative paths cannot be shadowed. Declaring react does not automatically declare react/jsx-runtime. There is no wildcard or remote module lookup. A change to this mapping forces a new link pass even with cached transforms.
- The public JS build and context APIs use the MoonBit session interface. The low-level link helper still handles the original pre-transformed relative graph format.

For a real React host, pass the following options alongside entry and files. Only the optional verification directory needs React.

~~~json
{
  "jsx": "automatic",
  "imports": { "@/labels": "labels.js" },
  "external": ["react", "react/jsx-runtime"]
}
~~~

~~~sh
npm ci --prefix react-check --ignore-scripts --no-audit --no-fund
node react-check/verify.mjs
~~~

This renders the included card with React DOM on Node, compares the resulting HTML, then checks an edited label, classic JSX and a lazy TSX component. It uses only fixed example inputs. Read the entry field from manifest.json when importing emitted code because module filenames can change between builds.

## Editing during a build

You can reuse the same `files` object across overlapping `context()` calls.
Each call captures the current filenames and string values before the first
asynchronous transform. Replacing or deleting a file then affects the next
call. With a getter, the linker reads the value once, on first use in that
build, and shares it with any `?raw` import. Use plain strings when the
contents must match the exact instant the call started. Unused getters
never run. Run `node --test rebuild.test.mjs` to reproduce the edit cases.
OpenAI Codex assisted with this change and its tests.

## Custom JSX factories and portable builds

Set `jsxFactory: 'view'` for a TSX component that imports its own `view`
function. Classic JSX also accepts `jsxFragment`. Both options are rejected
in automatic mode. A string `target` such as `'es2019'` applies to transformed
TS, TSX and JSX sources. Plain JS and MJS pass through unchanged. Switching
options on a live context invalidates the affected cached transformations.
Run `node --test jsx-options.test.mjs` to exercise these changes.

The graph core has no external MoonBit packages. The host uses the full
JavaScript build of es-module-lexer, its only npm runtime dependency.
This avoids requiring Wasm SIMD for parsing imports. Rattlebuild still
needs WebAssembly to transform TypeScript and JSX. The offline HTML
packages the compiler, lexer, linker and notices together.

## Reproduce the checks

After installation, run these commands from this directory.

~~~sh
moon fmt --check
moon test --target js
moon test --target wasm-gc
moon build --target js --release
node check.mjs
node --test rebuild.test.mjs bindings.test.mjs styles.test.mjs
node bench.mjs
~~~

The optional browser check uses Python Playwright with Chromium. Run `python3 test_playground.py` to write screenshots and `browser.json`. Set `CHROME_BIN` to use an existing Chromium executable.

The benchmark changes one module in a synthetic 41-file TypeScript project, warms up five times and times 35 pairs in alternating order. It checks full output equality. Both paths run the same MoonBit linker. This compares in-memory rebuilds within this package. It excludes disk I/O, cold startup and rendering.

## Origin

This experiment uses the [Rattlebuild compiler](../index.mjs) in the parent directory. That compiler uses Rattle and WebAssembly. The new graph, resolver and per-build state machine are written in MoonBit. OpenAI Codex assisted with implementation, tests and documentation. The repository MIT license applies to the original code. es-module-lexer is a separate MIT-licensed dependency.

## See which entry loads a module

Try the two-entry example 双入口商店. In the store, card.js loads on demand and receipt.js sits behind two dynamic imports. Switch to admin.js to see the same card become an initial dependency. The price.ts value is editable. Rebuild, switch the output selector and save the JSON to inspect all transformed sources. Inputs remain in this tab until reload. React must be provided by the host to run the JSX output.

The global initial flag describes the union of all entry points. For a single entry, use the matching item in routes. Its visits include each reachable source once. The root has an empty parent. Following parent links back to the root reconstructs one path with the fewest dynamic imports. A depth of 0 means statically reachable. The depth is a graph property and does not measure time or predict network requests.

MoonBit follows the static closure of each frontier before accepting deferred edges. A static path therefore wins over a dynamic path found earlier in the same layer. Per entry this costs O(V + E) time for the reachable graph. The result stores one parent per reachable file. Very large sets of entries may have overlapping trees. Native ESM handles star re-exports, binding conflicts and evaluation.

Run the independent all-pairs check on 1,000 deterministic graphs, then build and test a portable copy. Use the compiler distribution with its core sources under MOON_HOME/lib/core. Set MOON_HOME to the installation directory. Use an output path that does not yet exist.

~~~sh
node routes.test.mjs
python3 offline.py ../Rattlebuild.html
python3 test_offline.py ../Rattlebuild.html ../offline-report
~~~

The offline builder embeds the installed lexer, compiled linker, existing WebAssembly transform and license notices. It only supports the pinned file layouts. The optional test uses Chromium with networking disabled from the first navigation. It compares exported JSON to the Node build and checks for editor code execution with a harmless marker.

## Open a local React module set

Click **打开本机文件…**. Select the scripts and styles of one flat folder together. Pick **构建入口** to switch the entry. The app holds these files in memory, builds with automatic JSX and treats react, react/jsx-runtime, react-dom and react-dom/client as host dependencies. It never uploads the files or runs the editor contents. Re-selecting a valid set replaces the local workspace. The original files on disk are unchanged.

Use UTF-8, up to 128 files, 256 KiB each and 2 MiB total. Use letters A–Z or a–z, digits, hyphens, underscores and dots. The multi-file picker uses basenames. For nested paths select a folder instead. CSS Modules remain unsupported. The JSON export includes your transformed sources.

For an end-to-end fixture, use the four files in `playground/example` from [the main repository at f2fcd05](https://github.com/renaesop/rattlebuild/tree/f2fcd0580acbca8e212d5b128a317b76d90672aa/playground/example). Choose App.tsx as the entry. Expect four linked modules and two host imports. Change the route name in trails.ts, rebuild, then choose trails.ts in the output. The new name should appear immediately. Switch back to App.tsx to check the ordered local imports.

Run this check against either the default branch compiler in your checkout or a matching build from the main repository. Set RATTLEBUILD to the absolute path of a separate main checkout only if you want to use that compiler. Pass the same setting to the packer and Node tests. The optional final argument is the path to the four-file fixture. Omit it to test the self-contained example.

~~~sh
python3 offline.py ../editor.html
python3 test_local_files.py ../editor.html ../reports /path/to/main/playground/example
~~~

## Measure incremental builds on a real component

Run `node bench-ui.mjs /path/to/main/playground/example`. The benchmark reads the four trusted public fixture files once. It edits the data, component and stylesheet separately. Each trial alternates which compiler runs first, compares every output byte and checks that only the edited file changed. Each series excludes six initial builds and reports median times for forty timed edits. These are warm in-process Node build times. They exclude file reads, browser rendering, package installation and application startup.

## Keep editable source as text

Use `import starter from './example/App.tsx?raw'` or a literal dynamic import.
The default export is the original string. No JSX transform, nested imports
or style injection runs for a text request. The same physical file may also
be built normally. The two outputs have independent graph keys and cache
entries. Only local paths and the exact suffix `?raw` are supported.
The low-level JSON linker treats the supplied code as its input text.
Both targets have MoonBit regression tests. Run `node --test raw.test.mjs`
after building the JS library. Implementation and tests assisted by OpenAI Codex.

## Host packages

The optional `packages` list accepts complete package names, including
scoped names. For example, `packages: ['react', '@one/kit']` lets the host
provide `react/jsx-runtime` and `@one/kit/view`, but never `react-dom`.
Use `external` for a strict list of individual import paths. Both lists are
empty by default. An exact local alias takes precedence over a package.
MoonBit reports the paths that reachable code actually used. No metadata,
package or remote code is fetched, and export maps are up to the host.
Run `node --test packages.test.mjs` to check scoped and generated imports.

## Open a project folder

Click **打开项目文件夹…** in a browser with directory selection. Select just
the project to review. The editor keeps paths relative to that directory.
It skips hidden paths, node_modules, build, dist, _build, vendor and coverage.
The size and file count limits above include the root package.json if present.
Only source files are editable. The editor reads the root manifest for
dependency and peer dependency names, without running scripts or installing
packages. Exact React defaults still apply. Selecting a file used only as
text shows its ?raw output. A failed read or malformed dependency list keeps
the current workspace intact.

To compare the portable editor with Node on the original UI, install Python
Playwright and Chromium, build the offline page as above, and run
`python3 test_folder.py ../editor.html /path/to/main/playground ../reports`.
This test copies only the known sample files into a temporary tree.

## Build the upstream editor UI

This check compiles the playground itself, not just its starter example.
Use a trusted disposable checkout of Rattlebuild main at
`f2fcd0580acbca8e212d5b128a317b76d90672aa` as MAIN. Run from moonbit/
after the MoonBit build. The browser suite needs Chromium.

~~~sh
npm ci --prefix "$MAIN/playground" --ignore-scripts
CHROME_BIN=/path/to/chromium node check-playground.mjs "$MAIN"
RATTLEBUILD="$MAIN" CHROME_BIN=/path/to/chromium node check-playground.mjs "$MAIN"
~~~

MoonBit resolves and links the UI. The check compares four template exports
with their original text and requires Vite to load all eleven linked
modules. Vite still packages the final site and third-party dependencies.
The test host embeds two specific local fonts. The upstream worker and
React preview runtime are unchanged. The upstream test suite exercises
the editor, all fifteen templates, recovery after errors, and mobile
layout. A temporary test directory is removed on exit. No site is published.
