# [![Rattlebuild](docs/cover.svg)](https://renaesop.github.io/rattlebuild/)

<p align="center">
  <strong>在浏览器里改一行 TSX，看 React 组件当场变样。</strong>
</p>
<p align="center">
  <a href="https://renaesop.github.io/rattlebuild/"><b>▶ 打开 Playground</b></a>　·　<a href="#npm-预览版">快速上手</a>　·　<a href="#实测对比">性能实测</a>　·　<a href="README.md">English</a>
</p>
<p align="center">
  <a href="https://www.npmjs.com/package/rattlebuild"><img alt="npm next" src="https://img.shields.io/npm/v/rattlebuild/next?label=npm%20next&amp;color=47bc90"></a>
  <a href="https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/renaesop/rattlebuild/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-397b72"></a>
</p>

**Rattlebuild** 是一个用 [Rattle](https://github.com/anthropics/rattle) 编写的实验性编译器和打包器。它把 JavaScript、TypeScript、JSX 和 CSS 编译工作留在本地，同一份 WebAssembly 能在浏览器和 Node.js 里运行。API 参考 [esbuild](https://esbuild.github.io/api/)。

| 浏览器完整版 | 运行时 npm 依赖 | [esbuild 0.28.2 直接检查](test/upstream/README.md#esbuild-0282-compatibility-update) |
| :---: | :---: | :---: |
| **809 KB** · Brotli | **0** | **16,819 / 16,828** |

[![在浏览器中用 Rattlebuild 编辑 React 和 CSS，右侧实时显示山湖卡片](docs/playground.png)](https://renaesop.github.io/rattlebuild/)

**试试换个日落。** 在 [Playground](https://renaesop.github.io/rattlebuild/) 的 `trails.ts` 中把第一处 `'alpine'` 换成 `'sunset'`，看湖面换色。编译在当前标签页完成，预览在隔离的 iframe 中运行。

[发布记录](https://github.com/renaesop/rattlebuild/releases) · [上游测试](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml) · [MoonBit ES 模块链接器](https://github.com/renaesop/rattlebuild/tree/moonbit-esm/moonbit)

## npm 预览版

```sh
npm install rattlebuild@next
```

预览版包含完整编译器、TypeScript 声明和 `rattlebuild` 命令行。预览版超过 200 KB 的正式发布预算。已知差异涉及 ES5 原型属性处理、静态 `super`、异步生成器和 CLI 工作目录外的访问。CLI 单个输入上限为 256 KiB。

```js
import { initialize, transform, stop } from 'rattlebuild'

await initialize()
const result = await transform('const answer: number = 42', { loader: 'ts' })
console.log(result.code)
await stop()
```

Node.js 中可以省略初始化。浏览器完整版支持通过 `initialize({ wasmURL, worker: false })` 或 `initialize({ wasmModule })` 预加载可信的 Rattlebuild 模块。编译在调用线程运行。再次初始化前请先调用 `stop()`。

## 实测对比

用 Rattlebuild 0.3.0-dev.84、esbuild 和 esbuild-wasm 0.28.2、webpack 5.114.4 打包同一份 **65 个文件、48,923 字节** 的 ES 模块项目。每次都运行生成的 JavaScript，校验 64 个函数的计算结果。

**在 Chromium 中，Rattlebuild 首次打包用时比 esbuild-wasm 少 57.0%。** 预热后 esbuild-wasm 更快，每次全量打包中位数为 406.00 ms，Rattlebuild 为 561.30 ms。Node.js 下原生 esbuild 预热后最快。

浏览器下载的完整编译器和 JS 入口分别用 Brotli 压缩后，Rattlebuild 合计 **808,978 字节**，esbuild-wasm 合计 **2,720,092 字节**，前者少 **70.3%**。计时使用本地 HTTP 服务和未压缩文件。

![首次与预热打包时间中位数，单位为毫秒，越短越快](docs/benchmark.svg)

| 环境 | 工具 | 首次 ms | 预热后 ms | 产物 B | 产物 gzip B |
| --- | --- | ---: | ---: | ---: | ---: |
| Node.js | esbuild · native | 53.46 | 15.25 | 50,755 | 3,820 |
| Node.js | webpack · JS | 793.37 | 78.60 | 76,137 | 6,407 |
| Node.js | esbuild-wasm | 1,361.84 | 137.92 | 50,755 | 3,820 |
| Node.js | **Rattlebuild · Wasm** | 1,675.09 | 1,471.59 | 50,771 | 3,841 |
| Chromium | esbuild-wasm | 2,329.00 | 406.00 | 51,275 | 3,866 |
| Chromium | **Rattlebuild · Wasm** | 1,001.80 | 561.30 | 51,291 | 3,886 |

Node.js v22.22.0 从磁盘读取输入。Chromium 156.0.8078.79 在主线程运行两款 Wasm 编译器，通过相同的插件读取内存文件。webpack 使用 Node.js 版，未提供可同条件测试的官方浏览器 Wasm 编译器。

首轮从导入编译器计时，含初始化和首次打包。预热后每次重新打包整个项目。表中为 5 次首轮、25 次预热的中位数。目标为 ES2022，关闭压缩和源码映射。最后两列只统计生成的 JS。实测环境为 Linux x64，INTEL(R) XEON(R) PLATINUM 8573C，CPU 配额为 4 核。

[测试设计与复跑说明](benchmark/README.md) · [全部原始数据](benchmark/results.json) · [测试项目生成器](benchmark/workload.mjs)

```sh
npm ci --ignore-scripts
npm run build:browser
npm ci --prefix benchmark --ignore-scripts
CHROME_BIN=/usr/bin/chromium npm run bench --prefix benchmark
```

## esbuild 兼容性

浏览器和 Node.js 使用同一套 Rattle 词法分析器、语法分析器、JSX 转换器和代码生成器。JavaScript 入口负责加载 Wasm、链接模块、组合源码映射、调用插件和读写文件。

JavaScript API 的 `version` 和命令行的 `--version` 返回目标 esbuild 版本 `0.28.2`。要获取当前 Rattlebuild 的包版本，请读取 `rattlebuildVersion`。已覆盖的范围和剩余差异见[上游测试说明](test/upstream/README.md)。

CSS 压缩默认按 esbuild 的规则对颜色取整、合并简写属性和处理嵌套。若需要原有的颜色精度、回退声明顺序、选择器优先级和条件导入顺序，可在 `transform` 或 `build` 中设置 `preserveCSSSemantics: true`。此选项仅影响 CSS。

当编译器把 `import(name)` 降级为 `require` 时，简单标识符会在 Promise 回调里读取。若紧接着给变量重新赋值，加载的模块可能改变。语法压缩也可能改变类型转换顺序，Tree Shaking 可能跳过未使用的导入属性的 getter。CLI 仍限制在工作目录内读取文件，单个源文件仍有 256 KiB 上限，ES5 输出会保留对象自有的 `__proto__` 数据属性。

## 试用

推荐使用 Node.js 22.22 或更高版本。仓库附带编译好的 Wasm，示例无需安装依赖。

```sh
git clone https://github.com/renaesop/rattlebuild.git
cd rattlebuild
node examples/demo.mjs
```

```js
import { transform } from './index.mjs'

const { code } = await transform('const n: number = 42;', {
  loader: 'ts',
  minify: true,
})
console.log(code) // const n=42;
```

## 在线编辑和预览

打开[在线试用](https://renaesop.github.io/rattlebuild/)，修改 `App.tsx`、`trails.ts` 或 `styles.css`，就能看到效果。Rattlebuild 在本地 Web Worker 中打包虚拟文件。**Preview** 在沙箱 iframe 里渲染默认导出的 React 组件，**Output** 显示生成的 JavaScript 和 CSS。可在 **Settings** 中关闭自动运行、切换目标版本和 JSX 模式。点击 **Run** 或按 Ctrl/⌘ + Enter 重新编译。切换模板时会保留编辑内容，刷新页面后恢复初始示例。

编辑器使用 React、Radix UI 和 CodeMirror。隔离预览内置 React 和 React DOM 18.3.1，支持本地文件导入，限制外部脚本与数据请求。请只运行可信代码，长时间运行的程序仍可能使页面卡住。页面使用独立的依赖和锁文件。

在仓库根目录运行以下命令即可构建 GitHub Pages 页面。浏览器测试使用本机安装的 Chrome 或 Chromium，可通过 `CHROME_BIN` 指定路径。

```sh
npm ci --ignore-scripts
npm run build:browser
npm ci --prefix playground --ignore-scripts
npm run build --prefix playground
npm test --prefix playground
python3 -m http.server 4173 --bind 127.0.0.1 --directory _site
```

## 用插件加载虚拟模块

在[在线试用](https://renaesop.github.io/rattlebuild/)中选择 **Virtual plugin**。同一份插件也可以在 Node.js 中使用。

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

异步构建支持 `onStart`、`onResolve`、`onLoad`、`onEnd`、`onDispose` 和 `build.resolve`。用 `context(options)` 创建上下文后，可调用 `rebuild()`、`cancel()`、`watch()` 和 `dispose()`。同时发起的重建共享一次构建。取消后，请等待 `cancel()` 完成再重建。成功构建会在 `onEnd` 前写盘。监听采用轮询方式，使用完请在 `finally` 中调用 `await ctx.dispose()`。

在 Node.js 中，未提供 `files` 或 `readFile` 的文件入口可以读取磁盘上的绝对路径和工作目录以外的依赖。为这些构建指定 `outfile` 或 `outdir` 时默认写盘。设置 `write: false` 可在内存中取得输出。使用 `files: {}` 可将内置文件解析限制在虚拟文件中。插件本身以宿主权限执行，请只使用可信插件。命令行仍保留独立的工作目录限制。

## 本地开发服务器

Node.js 中的 `ctx.serve()` 收到请求后会执行构建。默认只监听本机 IPv4 回环地址，设置 `port: 0` 可由系统分配端口。不指定 `servedir` 时，生成文件直接挂在 URL 根路径。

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

使用文件入口时，可以调用 `await ctx.watch()` 监听修改。通过 EventSource 连接 `/esbuild` 后，`change` 事件会列出新增、删除和更新的输出路径。`copy` 入口保留原始字节与扩展名。如果刚改动的磁盘输入为空，监听器每隔 60 毫秒复读一次，最多 4 次。文件持续为空时仍会输出空文件。较慢的原地写入仍可能让监听器读到不完整的内容。建议先写好临时文件再原子替换，或用 `await ctx.watch({delay: 100})` 给写入预留时间，单位为毫秒。macOS 高并发读取时，替换输出的瞬间仍可能遇到 `ENOENT`。需要连续读取的程序可以重试打开文件。在主线程启动且不含插件的磁盘写入监听会使用独立的 Node 工作线程。插件和内存构建在调用方线程运行。使用这些 Node 接口时请保留包内的 `lib/` 目录。

监听模式也会跟踪配置文件和继承的配置。配置解析失败时，监听器会清理上一次生成且之后未被改动的产物，保留已被单独编辑的文件。未开启监听时，手动调用 `ctx.rebuild()` 遇到配置错误会保留旧产物。

开发服务器适用于本地可信项目。`servedir` 应指向包含输出目录的专用公开目录，显式指定的 `fallback` 文件也会对外提供。请将敏感文件放在这些路径之外。启用 HTTPS 需要同时指定 `keyfile` 和 `certfile`，允许跨域读取需显式配置 `cors.origin`。更多用法见[服务测试](test/serve.test.mjs)。

## 打包 CSS Modules

在示例页选择 **CSS Modules** 查看局部选择器。下面的构建会生成 JS 和 CSS 两份输出。JS 导出的 `name` 为 `card_title`，CSS 选择器为 `.theme .card_title`。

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

`local-css` 和 `global-css` 分别指定默认作用域。文件名以 `.module.css` 结尾时自动采用局部作用域。同文件的局部类可以互相组合，也可以通过 `from global` 引用全局类名。局部 `@keyframes` 的名称会与 `animation-name` 和 `animation` 中的引用一起改写。`var()` 和 `env()` 内的名称保持原样。局部容器名仍待实现。

[CSS 链接器](docs/parser-specs.md#css-import-order-and-module-names)先预留全局名称，再为各个样式表分配局部名称。两份同名的 `card.module.css` 都定义了 `.title` 时，只有重名项需要加后缀。启用 `minifyIdentifiers` 时也可以从 JS 导出读取最终类名。修改默认导出对象不会改变具名导出的值。要在 JS 中转导出类名，请使用 `export { title } from "./card.module.css"`。单独使用 `export *` 不会转出这些类名。

重复导入时会保留具名层第一次声明的位置和生效规则的顺序。如果外部导入与内联规则需要拆分同一个匿名层，构建会报错。部分条件层组合和压缩后的 JS 变量名仍与 esbuild 有差异。

要试用跨文件组合，可以在上例的文件列表中加入 `'base.module.css': '.base { display: grid }'`，并将卡片样式表换成 `.title { composes: base from "./base.module.css"; color: red }`。导出的 `name` 变为 `"base_base card_title"`，样式包包含两个规则。[组合测试](test/composition35.test.mjs)覆盖共享依赖、循环、缺失类名和插件重建。

## 拆分 ES 模块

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

调用 `load()` 时才加载独立的 `lazy` 文件。部署时请保持文件间的相对路径。多个入口共享依赖时，Rattle 会根据静态导入关系划分共享文件，同一模块只初始化一次。可用 `entryNames`、`chunkNames` 和 `publicPath` 设置输出名称和访问地址。命令行可用 `--bundle --format=esm --splitting --outdir=dist`。

每个分块最多包含一个 ES 模块体时，链接器可以保留[原生导入和再导出](test/split-bindings41.test.mjs)。一个入口更新变量后，另一个入口和后续动态导入都能读到新值。文件名哈希会计入依赖、命名模板和公共路径。只转发绑定的入口在元数据中的输入贡献可以是 0 字节。复杂依赖图、源码映射和标识符压缩仍走原有的模块包装逻辑，结果可能与 esbuild 不同。

当依赖模块动态导入转发其导出的入口时，部分 [ESM 依赖图](test/lazy69.test.mjs)在分块和单文件模式下都能复用入口的命名空间。修改导出变量后，再次读取会得到最新值。目标环境支持时，单文件模式可通过 `import(import.meta.url)` 引用入口自身。

## 按名称加载模块并注入变量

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

Rattle 解析器识别 `import()` 和 `require()` 中用字符串拼接或模板生成的相对路径。紧接斜杠的动态部分可以跨目录匹配。构建时收集候选文件，运行时每次调用只计算一次路径，按需执行对应模块。路径不存在时，`import()` 返回拒绝的 Promise，`require()` 抛出异常。没有匹配文件时构建会报告 `empty-glob`。

输出为单个文件时，等价的模板和字符串拼接可以[共用查找表](test/glob61.test.mjs)，每次调用仍会计算自己的路径。同一 CommonJS 模块成功加载后，`require()` 和 `import()` 可以复用结果。多次动态导入会拿到同一个命名空间。即使匹配同一个文件，不同的导入属性也会保留各自的模块。

拆分 ESM 输出时，[循环转导出](test/bindings67.test.mjs)可以共享同一个绑定。例如两个入口都转导出计数器时，通过任一入口调用递增函数，另一端也能读到新值。链接器会先检查名称冲突，再决定是否合并模块作用域。

输出格式为 ESM 且开启 `splitting` 时，多个入口和动态导入可以[共用同一个 CommonJS 叶模块](test/split66.test.mjs)。模块成功加载后只初始化一次，同步加载抛错后可以重试。静态导入先于入口代码执行，回调里的 `require()` 等到调用时才运行。

命令行对每个文件和标准输入设有 [256 KiB 的读取上限](test/cli66.test.mjs)。多读到一个字节就会报错，即使写入端尚未关闭。原有输出文件会保留。输入路径必须位于工作目录内。

命令行支持 `rattlebuild 'src/**/*.ts' --bundle --outdir=out` 和 `--inject:./settings.js`。注入文件经过插件解析，局部声明优先。不打包时，入口的同名声明仍可能遮蔽注入模块引用的全局变量。跨循环依赖的注入与注入代码的源码映射仍不完整。

## 构建时替换常量

在示例页选择 **Build constants**，切换 **Simplify syntax** 查看调试分支是否被移除。下面的代码导出字符串 `production`，函数的同名参数 `DEBUG` 保持不变。

```js
import { transform } from './index.mjs'

const { code } = await transform(
  'if (DEBUG) trace(); export const mode = process.env.NODE_ENV; export function local(DEBUG) { return DEBUG }',
  { define: { DEBUG: 'false', 'process.env.NODE_ENV': '"production"' }, minifySyntax: true },
)
console.log(code)
```

每个替换值用字符串表示，可写 JSON 或 `config.mode` 这类引用。原生解析器根据作用域识别全局读取，同一模块内共享对象和数组常量。启用替换时不支持 `with` 语句或保留 JSX。`drop: ['debugger', 'console']` 会移除调试语句和常见的直接控制台方法调用，也会移除参数中的副作用。间接调用和动态属性访问仍有限制。

构建时设置 `absPaths: ['log']` 可以让编译诊断显示绝对路径。加入 `'code'` 可以让生成代码的文件注释显示绝对路径，加入 `'metafile'` 可以让 JSON 构建元数据使用绝对路径。命令行示例 `--abs-paths=log,metafile` 只影响日志和元数据。绝对路径可能暴露本地目录名，分享前请检查输出。命令行写入元数据文件时需要指定 `--outfile` 或 `--outdir`。

`formatMessages(messages, { kind: 'warning' })` 可格式化诊断和源码位置，加上 `logStyle: 'visualstudio'` 可生成 Visual Studio 格式。在构建时启用 `metafile: true`，再调用 `analyzeMetafile(result.metafile, { verbose: true })` 查看字节数和导入路径。两个接口都提供以 `Sync` 结尾的同步版本。各输入文件的体积贡献为估算值，部分终端排版和诊断编号仍有差异。

## 支持范围

[解析器规范对照表](docs/parser-specs.md)列出 ECMA-262 与 W3C CSS 规范的具体条款、对应的 Rattle 源码及回归测试。

- [保留 JSX 时的属性改名](test/jsx80.test.mjs)支持单文件转换和 `bundle: false` 构建。此模式下仍不能同时打包、压缩标识符或生成源码映射。
- 打包时，[JSX 运行时依赖](test/jsx-imports78.test.mjs)在源码显式导入之后加载。[属性改名](test/props79.test.mjs)时同步更新带标记的字符串和[装饰器收到的属性名](test/decorator-props79.test.mjs)。[CSS Modules](test/css-modules78.test.mjs) 支持局部容器名和计数器样式名。
- **打包诊断**　[导入和导出错误](test/diagnostics77.test.mjs)会指向具体的代码位置。[配置诊断](test/config78.test.mjs)能追溯继承的 TypeScript 选项。同步加载遇到顶层 await 时，会显示[静态导入链](test/await77.test.mjs)。部分转换仍会丢失原始位置。
- **资源命名与分包**　[直接转导文件资源](test/hash76.test.mjs)时，公共路径会参与计算入口文件名。对于符合条件的无依赖 ESM 入口，[共享绑定](test/hybrid76.test.mjs)使入口和延迟执行的 `require` 都能读到更新后的导出。复杂依赖图和部分带源码映射的构建仍可能读到旧值。
- **对象属性与选择器**　[计算属性名](test/property75.test.mjs)中的 `__proto__` 会保留为对象自有属性。[CSS 嵌套展开](test/css75.test.mjs)会保留已识别的无效选择器边界，防止原规则意外生效。[异步方法](test/async75.test.mjs)等待实参时会保留之前取得的父类方法。
- **模块加载**　[通配符匹配到入口自身](test/link74.test.mjs)时可以读取初始化中的 CommonJS 导出。[压缩后的模块](test/minify74.test.mjs)会缓存成功加载的结果，初始化抛错后可以重试。[命令行](test/platform74.test.mjs)在文件系统不区分大小写时会提示导入路径的大小写差异，写入前也会检查目标是否指向输入文件。
- **脚本和类中的接收者**　[CommonJS 脚本](test/link73.test.mjs)的箭头函数与类计算属性名可以读取顶层 `this`，它指向初始导出对象。字段、方法和静态块使用各自的接收者。[私有方法调用](test/private73.test.mjs)会保留可选链的短路行为和调用接收者。
- **对象展开与名称保留**　[对象展开与剩余属性](test/ts73.test.mjs)共用复制可枚举属性的辅助函数。[名称保留](test/dce73.test.mjs)覆盖了部分不生成源码映射、不拆分代码的单文件 JS 构建。计算属性名、自定义的静态名称等情况仍有限制。
- **注入与别名**　[注入绑定](test/inject72.test.mjs)可以替换 JS、JSX 和 TypeScript 里的点分名称，注入模块在初始化时仍能读取原来的全局对象。转换成 CommonJS 或 IIFE 时，[具名导入和命名空间转导出](test/link72.test.mjs)可以共用一次模块加载。嵌套的 `var` 声明提升后，初始化表达式仍在原分支或循环中执行。
- **CSS 导入顺序**　与 esbuild 0.28.2 一样，默认打包时[带条件的图层声明](test/esbuild-parity.test.mjs)可能让 `@supports` 或 `@media` 块出现在外部 `@import` 之前。浏览器可能忽略后面的导入。
- **模块绑定**　部分静态 ESM 循环依赖可以直接共享具名绑定，初始化前读取词法变量仍会抛错。通过命名空间调用构造函数或指定基类时可以直接引用目标，普通方法调用保留接收者。ESM 入口转成 CommonJS 后，支持自引用的入口在初始化过程中共享同一个导出对象。
- **类访问器和注释**　支持更多自动访问器声明的降级，包括用 Symbol 作为计算属性名。打印器可以保留 JSX 表达式、返回值和导入属性中的注释。多条导入合并为一条命名空间导入时，仅保留首个带注释的属性子句。
- **旧式装饰器**　方法可以读到装饰器替换后的类，静态初始化期间读到原始类。同时包含计算成员名和静态初始化的类仍会保留原有内部绑定。
- **TypeScript 模块文件**　对 `.mts` 和 `.cts` 文件，`transform` 传入 `loader: 'default'` 和对应的 `sourcefile` 后，会采用与自动加载文件相同的语法限制。可用 `value as T` 和 `<T,>(v: T) => v` 避免歧义。显式传入 `loader: 'ts'` 则按普通 TypeScript 解析。后续常见的声明、分隔符和表达式错误会保留先前的歧义诊断，其他多错误组合仍可能与上游有差异。
- **dev.21 加载器变更**　`json` 和 `text` 的 `transform`、`transformSync` 默认输出 CommonJS。原先使用默认导入的代码请显式传入 `format: 'esm'`。JSON 转 ESM 时，[具名导出](docs/parser-specs.md#json-export-names-and-commonjs-re-exports)与默认对象的对应属性共享同一个值。目标环境支持任意模块名时，可以通过别名导入 `"x-y"` 等键。含孤立代理码的键、`default` 属性以及目标环境不支持的键名可通过默认对象读取。
- `transform` 支持 JS、TS、JSX、TSX、JSON、文本和基础 CSS。支持类和私有字段、生成器、正则、模板插值、解构、泛型及部分条件类型。支持映射类型、模板字面量类型、类型导入、重载声明擦除和构造函数参数属性。派生类中的参数属性支持在直接调用、条件分支或 `return super()` 后初始化。支持擦除仅用于类型的导入导出，遇到局部同名变量和保留的 JSX 时可能多保留部分导入。JS 和 TS 可生成 Source Map。Rattle 编译器支持部分基础值比较、一元表达式和字符串拼接的常量折叠。
- 在示例页选择 **Enum and namespace**，可以查看数字枚举的反向映射，以及合并到同一个枚举上的命名空间。已支持字符串成员、部分常量与计算表达式。命名空间支持对象和数组的解构导出。顶层 `export = value` 在模块主体执行完毕后赋给 `module.exports`。支持折叠常量成员和字符串值的 UTF-16 长度。动态初始化、成员写入或把枚举对象传给其他代码都可能阻止内联。这些变换后的源码映射仍待实现。
- 文件构建和虚拟项目打包可以通过 Yarn Plug’n’Play 查找依赖和继承的 TypeScript 配置。解析器能读取 `.pnp.data.json`，也能从常见的 `.pnp.cjs` 和 `.pnp.js` 中提取静态清单数据，无需执行脚本。Node 构建和 CLI 可在内存中读取[未压缩或使用 Deflate 压缩的 ZIP 成员](test/archive70.test.mjs)。归档和单个解压后的成员各自不能超过 256 KiB。暂不支持加密归档、ZIP64、归档内的符号链接、`ignorePatternData` 和任意初始化代码。清单也受 256 KiB 输入上限约束，见[相关测试](test/pnp37.test.mjs)。
- 启用 `preserveCSSSemantics: true` 后，打包器可使用条件相同的 `data:text/css` 导入，在[外部导入前保留图层顺序](test/import-layers53.test.mjs)。如果页面的内容安全策略禁止加载 `data:` 样式，层叠层顺序可能无法生效。
- 启用 `bundle: true` 后，[使用 copy 加载器的注入文件](test/inject-copy52.test.mjs)会原样复制，入口文件会导入生成的资源以执行其副作用。
- [依赖扫描和树摇](docs/parser-specs.md#unreachable-requests-and-declaration-effects)会跳过空 `try` 对应的 `catch` 中的模块请求，以及由字面量条件排除的分支。可达的 `finally`、有副作用的计算属性名和静态初始化会保留。如果未使用的对象或类只在方法体或实例初始化时执行操作，编译器可以移除整个声明。
- [标准装饰器](docs/parser-specs.md#public-decorators-and-async-tasks)支持为具名类的公开字段和自动访问器分别安排初始化顺序。类装饰器返回替代类时，先写入静态字段，再执行类初始化回调。私有成员装饰器以及部分涉及计算属性名、继承和静态初始化的组合仍不支持。
- 使用 `platform: "node"` 时，[Node.js 可以从 CommonJS 包中具名导入](docs/parser-specs.md#commonjs-exports-and-node-imports)静态可识别的导出。具名导入保留加载时的值，默认导入拿到的 CommonJS 对象可以读取后续更新。通配符和默认重导出可以共享同一次外部模块加载。
- [压缩条件分支](docs/parser-specs.md#conditional-exits-and-minified-output)时，对部分带空值检查的方法调用可使用可选链，也可简化函数末尾的提前返回。面向 Safari 16.3 之前的版本，访问函数或类表达式的属性时会补上括号。`transform` 输出的非空紧凑 JavaScript 以换行符结尾。
- 普通脚本打包到严格模式的 ES 模块时，可以保留[块内函数的外层绑定](docs/parser-specs.md#block-functions-and-runtime-require)。ESM 和 IIFE 输出中的动态 `require` 可以使用宿主提供的加载器，调用时仍无加载器会抛出错误。空 ES 模块没有隐式默认导出。
- 使用浏览器默认的[包入口选择规则](docs/parser-specs.md#package-entry-points-and-linked-names)时，`import` 和 `require` 引入同一个双入口包可以共享一份 CommonJS 实例。只用 `import` 时仍可选用 ES 模块。自定义 `mainFields` 或条件导出可以选择不同的文件。
- [CommonJS 打包](docs/parser-specs.md#commonjs-factories-and-entry-scope)可以推迟到首次 `require` 时才执行本地模块。重复调用共享导出对象，循环引用能读到已初始化的部分，加载失败后可以重试。新的输出逻辑适用于依赖都能在本地同步解析的模块图。混合导出、代码分割、源码映射和空白压缩仍走其他链接路径。
- 文件构建会在 `node_modules` 之外查找最近的 `tsconfig.json` 或 `jsconfig.json`。用 `tsconfig` 或 `--tsconfig=project.json` 可以指定配置文件。文件配置支持通过相对路径、包或数组继承其他配置，解析模块时支持 `baseUrl`、`paths` 和 `${configDir}`。虚拟项目可直接把配置文件放入 `files`，见[配置测试](test/tsconfig32.test.mjs)。
- `tsconfigRaw` 接收对象或含注释、末尾逗号的 JSON 字符串。支持 `useDefineForClassFields`、`alwaysStrict`、`strict`、`importsNotUsedAsValues`、`preserveValueImports`、`verbatimModuleSyntax` 和 JSX 工厂与运行时设置。TS 配置中早于 ES2022 的目标默认使用字段赋值语义。JS 语法降级由独立的 `target` 控制。使用内联配置时跳过配置文件查找及 `extends`。未指定 `baseUrl` 时，内联 `paths` 相对于工作目录。`tsconfig` 和 `tsconfigRaw` 不能同时传入。
- 在[在线试用](https://renaesop.github.io/rattlebuild/)中选择 **TSX component**，可切换经典转换、自动运行时和保留 JSX 三种模式。经典模式支持 `jsxFactory` 和 `jsxFragment`。设置 `jsx: "preserve"` 可保留 JSX 并擦除类型。设置 `jsx: "automatic"` 可自动导入运行时，`jsxDev` 附加源码位置，`jsxImportSource` 指定来源。启用 `minifySyntax` 后，未使用的 JSX 可以被移除，组件读取和属性里的调用仍按顺序执行。设置 `jsxSideEffects: true` 可保留工厂调用。Rattlebuild 扩展选项 `jsxRuntimeImports: false` 由调用者提供辅助函数。在虚拟项目中打包自动运行时时，请在 `files` 中提供运行时模块并设置 `bundle: true` 以解析包名。
- 降级到 ES2015 时，简单公有字段共用一个辅助函数来创建自有数据属性。函数、方法、构造函数和箭头函数支持 `function pick({id, ...rest}) { return rest }` 这类参数。生成器参数、嵌套模式和默认值相互依赖的参数列表仍有降级限制。
- 设置 `supported: { decorators: false }` 可以降级类的自动访问器。简单访问器可用原生私有字段或独立的 WeakMap 存储值。计算属性名只转换一次，[读取和写入共用同一个键](docs/parser-specs.md#template-objects-and-private-field-initialization)。复杂情况会走完整的类转换流程。详见[自动访问器和控制流测试](docs/parser-specs.md#accessors-control-flow-and-undefined-values)。
- 在示例页选择 **Target ES2015**，可切换输出版本。`target: 'es2015'` 会降级部分公有和私有类成员、静态块、异步函数与生成器、可选链、空值合并、逻辑赋值、幂运算、对象展开、部分剩余属性和可选的 catch 绑定。`supported: { 'optional-chain': false }` 可单独请求降级可选链。部分类特性共用降级步骤。
- 类声明支持[在计算属性名中暂停执行](docs/parser-specs.md#computed-fields-and-suspended-class-evaluation)。例如，异步函数中的 `class Record { [await key()] = 1 }` 在执行到声明时计算一次属性名，每个实例各自拥有该字段。匿名类表达式中有多个这类属性名时，仍有部分写法不支持。
- [异步方法](docs/parser-specs.md#super-properties-in-async-methods)降级后，`super.count += await delta()` 和 `super.run?.(await input())` 会使用原接收者。暂不支持在异步方法降级时删除 `super` 属性。
- 在 **Field decorator** 示例中，切换到 ESNext 会保留装饰器，切换到 ES2022 会生成公开字段的初始化代码。旧版 TypeScript 装饰器可用 `tsconfigRaw: { compilerOptions: { experimentalDecorators: true } }` 启用。
- 作用域检查区分词法声明、形参和提升的 `var`，类检查会在嵌套作用域中解析私有名称。诊断覆盖重复属性、重复 JSX 属性、写入私有方法，以及未用括号区分的 `??` 与 `&&`、`||` 混用。可以通过 `logOverride` 调整警告级别。
- 浏览器目标分别判断类、箭头函数、参数、循环和正则表达式等语法。例如 `target: 'chrome49'` 保留类声明并转换私有字段。可用 `supported: { arrow: false }` 单独关闭箭头函数。不受目标支持的正则字面量可能会转换为 `new RegExp(...)`，运行环境仍需具备对应的正则能力。详见[目标版本的支持范围](docs/parser-specs.md#partial-engine-support)。
- `target: 'es5'` 可转换常见箭头函数、模板字符串、对象简写与展开，以及模块包装代码。用户编写的 `let`、`const`、类和生成器等语法仍会报错。动态查找箭头函数捕获的 `arguments` 也可能阻止转换。
- 目标版本设置仅覆盖部分 JavaScript 语法。私有成员装饰器降级、复杂作用域和部分 `super` 访问尚不支持。发生降级时暂不支持源码映射、保留 JSX 或原始排版。运行时需提供标准内置对象。静态大整数属性名会转成精确的十进制键，超过 `Number.MAX_SAFE_INTEGER` 也能保持精度。运行时的大整数值仍需要 `BigInt`，函数原型等反射结果可能与原生语法不同。例如，箭头函数转成普通 ES5 函数后可以通过 `new` 调用。
- 可在 `supported` 中设置 `generator`、`const-and-let`、`import-assertions` 和 `import-attributes`。禁用生成器或词法声明时，编译器会对部分源码报错，也可以为自动生成的绑定输出 `var`。部分检查在删除无用代码之后执行。异步生成器和异步迭代共用降级步骤。
- 独立转换和不打包的构建可以为旧目标降级动态导入，也可通过 `supported: { 'dynamic-import': false }` 启用。转换后的代码在异步加载前读取模块路径，依赖运行环境提供 `Promise` 和 `require`。遇到同名的顶层绑定或 `with` 中的动态导入时会报错。
- 独立转换时，动态导入的条件表达式有两条字面量路径就可以拆分。目标环境不支持两种导入选项语法时，若第二个参数可能产生副作用，编译器会报错。打包时支持[嵌套条件请求](test/conditional62.test.mjs)中的字面量路径、相对路径通配符和动态路径，运行时只加载选中的分支。静态导入、动态导入和 CommonJS 调用可以共用同一份 [ES 模块初始化结果](test/graph62.test.mjs)。
- [可选方法调用](test/reference43.test.mjs)支持在 getter 执行前保存接收者，在参数默认值中也能保留这一行为。部分其他可选链仍会使用宽松的空值判断，或读取简单标识符两次。`document.all` 和带访问器的全局变量可能与原生语法表现不同。
- 设置 `supported: { using: false }` 可降级函数、代码块、部分循环和 [ES 模块](test/module-resources53.test.mjs)中的 `using` 与 `await using`。静态导入和导出仍保留在模块顶层。[异步函数降级](test/async-resources53.test.mjs)也会处理移入生成器的资源声明。正常返回或抛错时，资源都按注册的逆序释放。生成代码需要词法绑定和标准内置对象。暂不支持将资源管理降级到 ES5。
- 设置 `bundle: true` 和 `format: 'esm'` 后，[独立依赖、循环依赖和动态导入](test/async-link54.test.mjs)可使用顶层 `await`。异步依赖图启用分块时，每个输入模块分别生成一个原生 ES 模块。与 CommonJS、CSS 或数据模块混用仍有限制。同步 `require` 不能加载异步依赖，经转导出的间接依赖也一样。
- ESM 输出可保留外部模块的 [`import defer` 和 `import source`](test/phase-link54.test.mjs)，运行环境需要支持对应语法。关闭打包时，[注入文件](test/inject-forward54.test.mjs)可以转导出包中的字符串名称。
- [对象剩余属性降级](test/rest-bindings54.test.mjs)已支持默认参数、`catch` 绑定和循环头。变量声明中的[计算属性键](test/object68.test.mjs)只求值一次。即使求值时给源变量重新赋值，剩余属性也会从原对象读取。生成器参数和部分嵌套模式仍不支持。
- 设置 `supported: { 'for-await': false }` 可以单独降级异步循环，保留目标环境支持的[异步生成器](test/async68.test.mjs)。
- TypeScript 的 [`export =`](test/export68.test.mjs) 可以引用名为 `module` 的局部变量。如果重命名可能改变 `eval` 读到的值，编译器会报错。
- 设置 `platform: 'node'` 时，打包器将内置模块留给运行时加载。可在 `supported` 中分别设置 `node-colon-prefix-import` 和 `node-colon-prefix-require`。未知名称和 `node:test` 等必须带前缀的模块会保留 `node:`，避免旧版运行时误加载同名包。[Node 模块测试](test/node-modules36.test.mjs)还覆盖了动态导入降级后的加载时机。
- `try` 块内的字面量 `require` 未找到模块时可以保留到运行时。同一文件的其他位置如果必须加载这个模块，构建仍需解析成功。插件和已找到的依赖内部报错时构建会失败，见[可选依赖测试](test/optional-require33.test.mjs)。
- 单独转换 JS 和 TS 时，默认将标识符和字符串中的非 ASCII 字符转义。使用 `charset: "utf8"` 可以保留 Unicode 字符。正则表达式和带标签模板的原始文本保留原字符。浏览器目标默认会把含 `</script>` 或 `<!--` 的带标签模板转换为[缓存的模板对象](test/template42.test.mjs)，保留标签函数收到的原始文本。Node 和 neutral 目标默认跳过这一转换。转义尚未覆盖所有语法，在 HTML 中请使用独立脚本文件。
- 浏览器目标可为 33 个 CSS 属性选择厂商前缀。例如 `target: 'safari16'` 会在 `user-select` 前插入 `-webkit-user-select`。`local-css` 加载器会标出不合法的 `composes` 选择器在源码中的位置。如果来自不同文件的组合类设置了同一属性，`undefined-composes-from` 警告会标出两处声明。
- 设置 `supported: { "color-functions": false }` 可将静态的 `lab()`、`lch()`、`oklab()`、`oklch()` 和部分 `color()` 转为 sRGB。超出色域时可在原声明前生成回退颜色，变量通道和自定义属性保持原样。
- 设置 `supported: { "gradient-interpolation": false }` 后，编译器会用多个 sRGB 色标近似支持的静态渐变，处理部分色相路径和过渡提示。动态颜色或依赖实际布局的位置可能保留原始渐变。
- `:has()` 内的嵌套选择器可引用复杂的父选择器。如果目标环境无法等价表达某个 Shadow DOM 选择器，编译器会保留受影响的嵌套规则，并报告 `unsupported-css-nesting`。面向不支持嵌套的浏览器时请检查这条警告。
- 在 **CSS nesting** 示例中切换 Chrome 55、100 和 120，可比较嵌套选择器、带透明度的十六进制颜色、媒体查询和 `inset` 的输出。设置 `supported: { nesting: false }` 可以单独降级嵌套规则。部分渐变和广色域转换尚未实现，若展开父选择器列表会改变优先级，编译器可能保留 `:is()`，并对旧目标报告 `unsupported-css-nesting`。
- CSS 支持 `@scope`、嵌套规则、关键帧、自定义属性、媒体查询、数学表达式和 URL。语法压缩会化简部分 `calc()`，保留依赖变量、取值范围或单位换算的表达式。使用 `charset: "ascii"` 转义非 ASCII 字符，使用 `preserveFormatting: true` 保留原文。文件结束时遇到未闭合的块或函数会保留内容并警告，未闭合的注释会抛出语法错误，可从 `partialCode` 查看已恢复的 CSS。部分括号不匹配仍会中断转换。
- 开启 `bundle: true` 后，同一模块的静态导入和再导出共享[命名空间对象](test/namespace44.test.mjs)，能读到更新后的值。支持 Proxy 和 Symbol 的环境可按 UTF-16 顺序列出导出名，读取模块标签和反映当前值的数据属性描述符。缺少 Proxy 时使用只读访问器，整数键按普通对象的规则排序。来自 CommonJS 和外部模块的动态星号导出仍有互操作限制。
- `build` 接收标准输入、Node.js 磁盘入口或虚拟文件。支持多入口、默认和具名导入导出、命名空间、再导出、相对路径和目录入口。可输出 ESM、CommonJS 或 IIFE。副作用导入的 CSS 会单独输出。CommonJS 可变导出使用 getter，独立 ESM 入口和部分懒加载模块可读取更新后的导出值。复杂入口的再导出、部分导入和导出 `then` 的模块仍有限制。
- 设置 `external: ['lib', './src/assets/*']` 后，包及其子路径会保留为外部依赖。文件规则也会匹配以工作目录为基准的解析结果。直接命中导入原文时保留原写法。解析后命中的文件会按 JS 或 CSS 输出文件的位置改写相对路径，见[路径测试](test/externals40.test.mjs)。
- 无循环依赖且能确定绑定归属的静态 ES 模块可以共享作用域，转导出会追溯到原始声明。[链接器](test/scope40.test.mjs)可以直接读取部分命名空间属性，也能给初始值简单的同名变量分配独立名称。其他模块图仍可能需要包装函数。CSS 打包按输出文件计算资源相对路径，并处理循环导入。复杂条件下的层合并和外部 `composes` 的路径改写仍有限制。
- 面向 ES2020 之前的目标，编译器可将[命名空间重导出](docs/parser-specs.md#namespace-exports-and-unused-expressions)转换为命名空间导入和本地导出。删除参数为字面量且结果未使用的 `Symbol` 调用时，编译器假设环境使用标准内建对象。即使初始值是 `null`，`await using` 仍保留异步清理步骤。
- [静态重导出](docs/parser-specs.md#live-re-exports-and-json-namespace-access)支持通过中间模块实时读取外部 ESM 绑定。带全局名的 IIFE 在执行成功后才写入结果，内部命名空间保持独立。多个中间模块重导出同一个无依赖的 CommonJS 模块时，可以只加载一次并保留属性的实时取值。
- 项目打包时，`icons["arrow-left"]` 这类静态访问可删去 JSON 中未使用的键。动态键访问会保留命名空间。`import { item } from "./data.json"` 可以移除未使用的顶层属性。同时导入默认对象时，具名导出与默认对象的同名属性初始值共享引用。带 `with { type: "json" }` 的文件只提供默认导出。内置文件加载器也支持 `type: "text"` 和 `type: "bytes"`，插件可以自行处理其他属性。关闭打包时，JSON 和文本入口默认输出 CommonJS。
- 在 `node_modules` 中省略扩展名时优先查找 JavaScript，再查找 TypeScript。以斜杠、`.` 或 `..` 结尾的路径按目录解析。重复入口或资源写入同一路径时，只有输出字节完全相同才能共用该文件。
- 项目打包会读取包内的 `sideEffects: false` 和相对路径数组。JavaScript 导入先校验再删除未读取的绑定，TypeScript 可以在解析模块路径前省略未使用的导入。`file` 导入提供资源 URL，`copy` 导入保留对复制文件的运行时引用。未指定公开路径时，每个入口按自身所在目录引用资源。
- 文件和插件构建从 Rattle 解析器获取静态导入、导入属性、字面量 `require`、动态导入、CSS `@import` 和 `url()`。模块缓存会区分命名空间、后缀和导入属性。打包 JS 和 TS 时，宿主会按实际输出位置合并原生源码映射。打包时可读取尾部 `sourceMappingURL` 指向的[非分段输入映射](test/input-maps70.test.mjs)，支持 JSON 数据 URL 和工作目录内的相对路径。链接器不会联网下载映射，也不会逐个打开映射中列出的原始源文件。[普通 CSS 源码映射](docs/parser-specs.md#css-source-maps-and-javascript-output)支持本地导入和 URL 改写，能跟踪选择器、声明及属性值。生成的外层规则、提升的外部导入和文件标签可能没有映射。[TSX、CSS Modules 和 JSON 打包映射](test/compat84.test.mjs)会保留原始源码位置。若为目标浏览器展开嵌套规则、改写属性值或添加前缀会使已记录的位置失效，构建会明确报错。插件过滤器使用 JavaScript 正则引擎，并拒绝部分 Go 不支持的写法。同步构建不能使用插件。
- 项目解析器支持 `#/` 开头的包内导入。HTTP、HTTPS 和省略协议的 URL 保留为外部引用。导入 `data:` URL 时可以直接编译 `text/javascript`、`application/json` 和 `text/css`，其他媒体类型保留为外部引用。内置的 `data:` 加载器没有本地目录，不能直接导入磁盘文件。
- 文件构建支持常见的 `package.json` 导入映射、条件导出、通配符子路径、以斜杠结尾的目录映射、浏览器替换和主入口字段。浏览器映射可重定向或禁用包和文件导入，跨包循环映射会报错。可配置 `alias`、`mainFields`、`conditions`、`platform`、`packages`、`nodePaths` 和 `external`。简单的虚拟项目默认使用相对路径解析器，加上 `bundle: true` 可以显式选择项目解析器。支持字面量 `module.require`、CommonJS 命名空间 getter、再导出和缓存。Node.js 完整解析规则和 ESM 循环初始化仍待补齐。
- `transform` 的 `banner` 和 `footer` 使用字符串，`build` 使用以 `js` 或 `css` 为键的对象。二进制输入支持 `binary`、`dataurl` 和 `base64`。[二进制加载器](test/bytes67.test.mjs)返回缓冲区长度与输入一致的 `Uint8Array`。所有指定的目标环境都支持时会使用 `Uint8Array.fromBase64`，可以用 `supported: { 'from-base64': true }` 或 `false` 覆盖检测结果。不指定目标或覆盖设置时，可执行构建使用普通字节数组。文件加载器默认按内容生成文件名，可用 `assetNames` 配置 `[name]`、`[hash]`、`[ext]`，用 `publicPath` 设置资源 URL 前缀。
- 单文件转换支持 `format: 'cjs'` 和 `format: 'iife'`，外部静态依赖使用运行时 `require`。IIFE 的 `globalName` 可使用标识符及字面属性路径。支持 `keepNames` 保留部分函数与类的推断名称。格式转换暂时不保留源码位置。
- `transform` 和 `build` 的 `logOverride` 可关闭指定警告或把它提升为错误。支持 `confusing-typescript-cast`、`semicolon-after-return` 和 `unsupported-require-call` 等警告。例如 `logOverride: { 'css-syntax-error': 'error' }` 会保留 CSS 的位置和备注。命令行支持 `--log-override:duplicate-object-key=error` 和 `--log-level=silent`。静默模式的编译错误仍会返回非零退出码。
- `minifySyntax: true` 可简化部分常量表达式、条件分支、返回语句和 CSS 属性值。例如 `if (ready) run(6 * 7);` 会生成 `ready && run(42);`。在示例页选择 **Conditional calls** 或 **Style sheet** 可以单独切换语法简化和紧凑排版。
- `minifyWhitespace` 控制紧凑排版，`minifyIdentifiers` 缩短局部变量名和标签。`minify: true` 请求同时启用三项。单项可显式关闭，例如 `--minify --minify-identifiers=false`。涉及 `eval`、`with`、`keepNames`、公开声明和转义名称时会保守处理。显式改名暂不能与源码映射、保留排版或保留 JSX 同时使用。
- `mangleProps: /_$/` 适合只在项目内使用的属性。用 `reserveProps` 排除名称，用 `mangleQuoted: true` 纳入支持的字符串键。目前只处理符合标识符语法的名称。传入 `mangleCache: {}`，下次转换可复用返回的缓存。值为 `false` 的名称不会改动。外部代码或动态拼接的键仍可能依赖原名。
- `pure: ['trace']` 可删除结果未使用的调用，并保留实参中的副作用。`ignoreAnnotations` 忽略纯调用注解和包的副作用提示。命令行可用 `--pure:trace` 和 `--ignore-annotations`。
- [链接器](test/reexport83.test.mjs)保留外部模块再导出的实时绑定。未打包时，[注入文件](test/inject83.test.mjs)可以直接转导外部名称。对能够校验生成位置的部分文本导入及空模块，链接器可生成[源码映射](test/maps83.test.mjs)。
- 用 [`dropLabels`](test/drop-labels82.test.mjs) 或 `--drop-labels=TRACE` 删除带标签的语句。只在这些语句里出现的依赖和 JSX 辅助函数不再引入。保留 JSX 时仍无法使用 `define` 和 `drop`。
- [脚本和样式](test/names82.test.mjs)分别生成扩展名和内容哈希。可以通过构建元数据中 JS 输出的 `cssBundle` 查找样式表。每个入口会收集经动态导入可达的样式。示例见[加载器](test/loading82.test.mjs)和[动态导入](test/imports65.test.mjs)。
- [构建和命令行](test/legal81.test.mjs)可用 `legalComments` 或 `--legal-comments=` 选择 `inline`、`none`、`eof`、`linked` 和 `external`。打包时默认把许可证注释放到文件末尾，其他构建默认原位保留。指定输出路径后，`linked` 和 `external` 会把声明写入同目录的 `.LEGAL.txt` 文件，前者还会在代码中添加引用。共享分块和样式表各自收集声明。
- [保留 JSX](test/jsx81.test.mjs) 时会保留子表达式里的注释。链接器支持[装饰器的具名导入](test/ts81.test.mjs)与[对象简写属性中的常量读取](test/props81.test.mjs)。
- JavaScript 与 CSS 转换支持 `legalComments` 的 `inline`、`eof`、`external` 和 `none` 模式。`external` 模式可从返回的 `legalComments` 读取声明。JavaScript 提取注释暂不能与源码映射、保留排版或保留 JSX 同时使用。`inline-style` 和 `inline-script` 分别控制 CSS 和普通 JS 字符串中结束标签的转义。
- 单文件 CSS 转换默认采用 ASCII 转义，非空输出即使压缩也以换行结束。需要原样输出 Unicode 字符时可设 `charset: 'utf8'`。保留排版模式下保留源文本。
- 显式指定 `format: 'esm'` 可以把具名重导出和命名空间重导出写成静态导入与排序后的导出列表。打包时，部分 JSON、文本和文件导入可与入口共享作用域。文件 URL 保留查询参数和片段。JavaScript 的数据 URL 可在百分号编码和 base64 间选择，CSS 资源继续使用 base64。
- 打包和 IIFE 转换默认开启保守的 Tree Shaking。转换单个文件时可设置 `treeShaking: true`。压缩可能移除部分注释，请保留必要的许可声明。
- 运行 `rattlebuild src/main.ts --bundle --outfile=dist/app.js --watch` 可以监听文件变化。关闭标准输入时监听结束。用 `--watch=forever` 可让监听继续，`--watch-delay=100` 表示检测到变化后等待 100 毫秒。重建失败会保留上次成功的输出。加上 `--mangle-props=_$ --mangle-cache=names.json` 可跨构建复用属性名。缓存文件应放在工作目录内，路径不能与输入或输出文件重合。参见[命令行测试](test/cli64.test.mjs)。
- 浏览器及 Node.js 共用一份 Wasm。提供 `transformSync`、`buildSync` 和 `stop()`。命令行支持标准输入或多个文件入口。多个入口需指定 `--outdir`。依赖和包描述文件的读取范围限制在工作目录内，符号链接指向的文件也受此限制。文件构建默认按真实路径识别模块。使用 `--preserve-symlinks` 或 `preserveSymlinks: true` 时保留链接路径，并相对链接所在目录解析依赖。命令行优先查找本地依赖，然后查找 `NODE_PATH` 中位于工作目录内的目录。

```sh
printf 'const n: number = 42' | node bin/rattlebuild.mjs --loader=ts --minify
printf 'function read(x) { return x?.n ?? 42 }' | node bin/rattlebuild.mjs --target=es2015
printf '<div>Hello</div>' | node bin/rattlebuild.mjs --loader=jsx --jsx=automatic
node bin/rattlebuild.mjs main.ts --bundle --format=esm --outfile=out/app.js --analyze
node bin/rattlebuild.mjs app.ts --define:DEBUG=false --drop:debugger --minify-syntax
node bin/rattlebuild.mjs app.ts worker.ts --bundle --platform=node --conditions=development --outdir=out --out-extension:.js=.cjs --sourcemap
node bin/rattlebuild.mjs input.ts --format=cjs --keep-names --tsconfig-raw='{"compilerOptions":{"useDefineForClassFields":false}}'
```

指定入口文件或启用 `--bundle` 时，`--analyze` 会把输出体积写到标准错误流，`--analyze=verbose` 还会列出导入路径。两种模式都可以和 `--metafile=graph.json` 一起用。参数错误或编译失败时会保留已有输出文件。

给常量赋值时，单文件转换可发出 `assign-to-constant` 警告，打包时会报错。类体内的类名也受此约束。`logOverride` 也支持 `assign-to-import`、`call-import-namespace`、`direct-eval` 和 `import-is-undefined`。参见[命令行与定位测试](test/cli-diagnostics56.test.mjs)。

解析器可以保留延迟导入和源码阶段导入语法。`supported` 中的 `import-defer` 和 `import-source` 控制目标环境诊断，打包时这两种导入要求目标模块为外部依赖且输出为 ESM。

ES 模块转换为 CommonJS 或 IIFE 时，普通导入会在每次使用时读取依赖的当前值。带引号的名称（如 `"a b"`、`""` 和 `"*"`）也可以跨模块重新导出。

即使不开启代码拆分，常规 ES 模块之间的导入也能读到绑定的最新值。循环依赖可以提前调用已提升的函数。模块求值抛错后，再次导入同一 ES 模块会得到原来的异常。CommonJS 加载失败后允许重试。使用直接 `eval` 的模块仍按快照读取导入值。

[标识符压缩](test/minify70.test.mjs)可以在同级作用域间复用短名称，并区分导入别名、私有成员和直接 `eval` 使用的绑定。打包时，如果局部变量遮蔽了 `BigInt` 构造函数，[大整数字面量降级](test/bigint70.test.mjs)可改用 `globalThis.BigInt`，需要运行环境提供这个接口。

每个源文件上限 256 KiB。标识符采用 Unicode 17.0 字符表，部分转义关键字和模块名尚不支持。部分导出是快照，通用循环依赖、实时绑定、语法降级、插件行为及 esbuild 选项尚未完全兼容。部分语法可能报错或产生语义差异，请勿将编译器用于验证不受信任的输入。

## 使用固定版本的构建工具

Linux x64 开发环境可以运行 `npm ci --ignore-scripts`、`npm run setup` 和 `npm run build`。安装脚本下载指定版本的社区编译器，读取[仓库中的 rattle-wasm v0.1.0 原始归档](tools/)，并校验两者的 SHA-256。归档仅供构建使用，不随 npm 包和在线试用页面发布。请在隔离环境中使用这些第三方工具。

## 使用本地自举的 Rattle 编译器

在支持 AVX2 的 x86-64 Linux 上，按[官方说明](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/README.md#building-from-source)从 AnTT 自举 Rattle。上游估计在 12 核、32 GiB 内存的机器上需要 4 到 6 小时。两个仓库的固定提交和完整命令见[源码构建说明](README.md#use-a-locally-bootstrapped-rattle-compiler)。

已有对应源码和自举产物时，在 Rattlebuild 仓库根目录运行以下命令。第一个参数是包含 `build/rattle` 和 `build/stage5` 的目录，第二个是 [rattle-wasm](https://github.com/mikamika06/rattle-wasm/blob/f96a367f10e12a466566d5af5021a575fe243e32/docs/BUILDING.md) 源码仓库。

```sh
npm ci --ignore-scripts
npm run build:local -- ../rattle/rattle ../rattle-wasm
npm test
git diff --exit-code -- dist/rattlebuild.wasm
```

此流程跳过 `npm run setup`，用本地编译器构建社区 Wasm 后端，并重新生成标准库和项目的中间代码。缺少输入或版本不匹配时会退出，不会自动改用预编译工具。使用者需要自行确认自举产物的来源。开发版 CI 仍通过 `npm run setup` 下载校验过的社区二进制工具。两种方式都用 npm 中的 Binaryen 优化产物。[构建测试](test/local-build.test.mjs)模拟缺少输入、版本不符、源码有改动和优化失败的情况。验证实际自举产物时，还需要执行以上命令并检查最后的 Git 对比结果。

## 浏览器精简构建

在仓库根目录执行以下命令。构建会使用仓库中的 Wasm，无需安装 Rattle 工具链。

```sh
npm ci --ignore-scripts
npm run build:browser
```

部署 `dist/browser/` 目录的内容，保留许可证文件和目录结构。入口仍是 `./index.mjs`，Wasm 的相对路径仍是 `./dist/rattlebuild.wasm`。构建时用 Terser 去掉格式字符并缩短局部变量名，保留公开 API 和原有 Node 入口。

如果应用只做单文件转换，打包时从包入口按名称导入 `transform` 或 `transformSync`，支持 tree shaking 的打包器可以移除未使用的构建和插件代码。仍需将完整 Wasm 文件放在相对输出入口的 `./dist/rattlebuild.wasm`。下表统计直接在浏览器中加载完整 API 的体积。

| 浏览器资源 | 原始字节 | gzip | Brotli |
| --- | ---: | ---: | ---: |
| `index.mjs` | 357,875 | 118,663 | 101,146 |
| `dist/rattlebuild.wasm` | 2,415,407 | 895,516 | 707,832 |
| 合计 | 2,773,282 | 1,014,179 | 808,978 |

支持预压缩的服务器可以按请求头 `Accept-Encoding` 选择 `.br`、`.gz` 或原文件。返回压缩文件时设置对应的 `Content-Encoding`，并对这些资源返回 `Vary: Accept-Encoding`。保留原请求地址，JS 和 Wasm 的 MIME 类型分别为 `text/javascript` 和 `application/wasm`。如果托管服务自带压缩功能，只需部署原文件和许可证。运行 `npm run test:browser` 可重新构建并验证压缩内容及 API。

### 按需加载编译器

在已安装开发依赖的 Linux x64 环境下运行 `npm run setup` 准备工具链，再运行 `npm run build:transform`。输出目录为 `dist/transform/`。用 `npm run test:transform` 重新构建并检查两个入口。只需选择一个入口。

| 入口和使用场景 | gzip 字节 | Brotli 字节 |
| --- | ---: | ---: |
| `index.mjs` 仅转换脚本或数据 | 790,634 | 622,111 |
| `index.mjs` 仅转换 CSS | 208,285 | 168,984 |
| `index.mjs` 两类都转换 | 974,653 | 769,535 |
| `lazy.mjs` 先转换脚本或数据 | 791,926 | 623,230 |
| `lazy.mjs` 先转换 CSS | 209,577 | 170,103 |

`index.mjs` 导出 `transform`、`transformSync`、`stop` 和两个版本号。保留 `dist/script.wasm`、`dist/css.wasm` 及许可证。按实际 loader 加载模块，包含 `default` 推断的文件类型。CSS 指定 `globalName` 时还需要脚本模块校验名称。

`lazy.mjs` 还支持打包、上下文、诊断格式化和元文件分析。部署时另保留 `full/`。首次使用 `build` 或 `context` 会再下载完整浏览器入口和 Wasm，合计 808,978 字节 Brotli。成功后转换也会复用完整版。如果大多数会话都要打包，优先用 `dist/browser/index.mjs`。

浏览器中先用异步 `transform` 预热相应语言，随后可用 `transformSync`。混合入口的 `buildSync` 需要先完成一次异步 `build` 或 `context`。并发调用共享加载任务，`stop()` 清空编译缓存。所有入口都保留原有输入大小和路径限制。

## 体积与验证

体积目标按十进制 KB 计量，要求 gzip 后严格小于 200,000 字节。在 Linux x64 上使用 Node.js 22.22.0 测量，v0.3.0-dev.84 的 Wasm 为 2,415,407 字节，gzip 后为 895,516 字节。体积检查仍使用仓库根目录的可读版 JavaScript 入口，分别 gzip 后合计 1,076,456 字节。不同平台和 zlib 版本的结果可能略有差异。测试归档、命令行、Node 服务器与工作线程模块、开发工具不进入浏览器包。当前开发版已经超出预算。开发版 CI 使用 `npm run size:report` 报告超额，非开发版和 `npm run size` 仍严格检查上限。

完整版在 Binaryen 之后运行[最后一道 Wasm 代码生成步骤](scripts/wasm-codegen.mjs)，共享栈保护、诊断位置还原和连续写入指令，并简化泛型迭代器中的条件分支。引用频率最高的一组函数保留原始指令。额外调用可能让部分输入处理变慢。模块仍只有原来的四个宿主导入，无需额外运行时依赖。运行 `node --test test/wasm-codegen.test.mjs` 可验证内存越界、栈保护和诊断行为。

[测试归档](test/upstream/)完整保留了 esbuild v0.28.2 提交中的源码、测试、预期结果及快照。运行 `npm test` 检查本项目，运行 `npm run test:upstream` 检查上游兼容性。后者会执行受信任的上游测试代码，需要隔离环境，详见[验证说明](test/upstream/README.md)。

可用 `lineLimit: 80` 或 `--line-limit=80` 为 JS 和 CSS 输出设置建议行长。设为 0 可关闭换行。为避免改变程序行为，部分长标记可能保留原长。保留 JSX 语法时暂不换行。

最近一次 [Linux 全量测试](test/upstream/README.md#esbuild-0282-compatibility-update)运行了 16,828 项已接入的检查，16,819 项通过，9 项失败。Unix 打包检查通过 1,064/1,068，其中模块链接、属性混淆和 TypeScript 降级的 6 项问题均已修复。仓库保留原有的 [dev.82 基线](test/upstream/README.md#v030-dev82-linux-test-run)。仍有尚未接入的测试。[上游兼容检查](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml)会逐项比对并报告缺失的用例和新增回归。只要还有失败项或待接入的测试，严格检查就会失败。从仓库发布时，`prepublishOnly` 依次执行严格体积检查、项目测试、上游全量检查和 Linux 基线比对。其中任何一步失败都会中止常规 npm 发布流程。源码重建需要支持 AVX2 的 x86-64 Linux，详见[构建说明](README.md#build-from-source)。本项目使用社区 Wasm 后端，未做形式化证明。

原创代码采用 [MIT 许可证](LICENSE)。上游组件见 [NOTICE](NOTICE)。
