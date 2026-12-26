# [![Rattlebuild](docs/cover.svg)](https://renaesop.github.io/rattlebuild/)

用 Node.js 把 TypeScript、JSX 和 CSS 打包成网页。也可以在浏览器中用同一份 Wasm 编译。项目仍处于预览阶段。

[▶ 在线试用](https://renaesop.github.io/rattlebuild/) · [完整指南](docs/guide.zh-CN.md) · [性能实测](benchmark/README.md) · [English](README.md)

## 在前端项目中使用

在项目根目录执行，建议使用 Node.js 22 或更高版本。把 `src/main.ts` 换成你的应用入口。

```sh
npm install -D rattlebuild@next
npx rattlebuild src/main.ts --bundle --outdir=dist
```

这会生成 `dist/main.js`。如果入口里有 `import './style.css'`，还会生成 `dist/main.css`。将下面两行加入项目根目录的 HTML，没用 CSS 时省略第一行。

```html
<link rel="stylesheet" href="./dist/main.css">
<script defer src="./dist/main.js"></script>
```

想用 Node.js 脚本控制构建，可将以下内容保存为 `build.mjs`，执行 `node build.mjs`。npm 包已包含编译器，无需配置 Wasm 路径。

```js
import { build } from 'rattlebuild'

await build({ entryPoints: ['src/main.ts'], bundle: true, outdir: 'dist' })
```

## 直接运行示例

在本仓库中进入 [TypeScript + CSS 项目](examples/frontend)，执行 `npm ci` 和 `npm run dev`。打开终端打印的本地地址，修改源码后刷新。运行 `npm run build` 生成可部署的 `dist/`，包括 HTML。

使用 React 可以从 [React 18 + TSX 示例](examples/react) 开始。进入该目录执行 `npm ci` 和 `npm run build`。示例从本地 npm 包复制 React 的生产文件，保留 256 KiB 编译输入限制。

## 性能与兼容性

65 个文件的打包耗时中位数（毫秒），使用本仓库源码。npm 的 dev.84 尚未包含这些优化。首次含初始化，预热为同一进程内原样重建并命中缓存。每次单独运行 CLI 都是首次构建。

| 环境 | 工具 | 首次 | 预热 | 改 1 个文件 | 改全部文件 |
| --- | --- | ---: | ---: | ---: | ---: |
| Node.js | esbuild · native | 60.59 | 15.52 | 10.99 | 17.48 |
| Node.js | webpack | 812.20 | 89.71 | 86.43 | 106.25 |
| Node.js | esbuild-wasm | 1,500.17 | 164.74 | 160.55 | 152.99 |
| Node.js | **Rattlebuild** | 410.16 | 17.92 | 16.67 | 178.59 |
| Chromium | esbuild-wasm | 2,078.30 | 412.20 | 382.60 | 388.90 |
| Chromium | **Rattlebuild** | 744.50 | 19.20 | 20.60 | 157.10 |

[跨平台实测](benchmark/README.md#platform-builds)覆盖 Linux、macOS 的 x64 和 arm64，以及 Linux RISC-V 真机，打包产物逐字节一致。

[六组基准和复跑命令](benchmark/README.md) · [缓存与内存](docs/guide.zh-CN.md#构建复用与内存) · [上游测试](test/upstream/README.md#esbuild-0282-compatibility-update)

目标为 esbuild 0.28.2。直接检查通过 16,819 / 16,828，仍有 9 项差异及未覆盖用例。正式版的 200 KB gzip 目标尚未达到。

[MIT](LICENSE) · [发布记录](https://github.com/renaesop/rattlebuild/releases) · [MoonBit ES 模块链接器](https://github.com/renaesop/rattlebuild/tree/moonbit-esm/moonbit)
