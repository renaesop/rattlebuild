# [![Rattlebuild](docs/cover.svg)](https://renaesop.github.io/rattlebuild/)

用同一份 Wasm 编译器在 **Windows、macOS、Linux（含 RISC-V）** 和浏览器中打包 TypeScript、JSX 和 CSS。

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

[TypeScript + CSS](examples/frontend) 和 [React + TSX](examples/react) 示例均可在各自目录执行 `npm ci` 和 `npm run build`。

## 一份 Wasm，七个平台

七个平台的 8 份 JS 和 TSX 打包产物及 CSS 转换结果逐字节一致。[65 个文件的 TSX 项目](benchmark/README.md#platform-builds)在 GitHub Actions 上实测，取三轮中位数（毫秒）。

| 平台 | 首次 | 原样重建 | 改 1 个文件 | 全部修改 |
| --- | ---: | ---: | ---: | ---: |
| Windows x64 | 442 | 66 | 65 | 233 |
| Windows ARM64 | 392 | 79 | 79 | 227 |
| macOS x64 | 551 | 60 | 71 | 330 |
| macOS ARM64 | 192 | 17 | 18 | 109 |
| Linux x64 | 373 | 25 | 28 | 190 |
| Linux ARM64 | 278 | 24 | 29 | 161 |
| Linux RISC-V（RISE 真机） | 2,790 | 231 | 245 | 2,014 |

构建耗时包含写盘，首次含初始化。硬件和负载不同，跨平台耗时仅供参考。

<details>
<summary>与 esbuild、webpack 对比（Node.js 和 Chromium）</summary>

以下为另一组含 65 个文件的 JS 项目构建耗时中位数（毫秒）。预热为同一进程内原样重建，CLI 每次启动都会重新初始化。

| 环境 | 工具 | 首次 | 预热 | 改 1 个文件 | 改全部文件 |
| --- | --- | ---: | ---: | ---: | ---: |
| Node.js | esbuild · native | 60.59 | 15.52 | 10.99 | 17.48 |
| Node.js | webpack | 812.20 | 89.71 | 86.43 | 106.25 |
| Node.js | esbuild-wasm | 1,500.17 | 164.74 | 160.55 | 152.99 |
| Node.js | **Rattlebuild** | 410.16 | 17.92 | 16.67 | 178.59 |
| Chromium | esbuild-wasm | 2,078.30 | 412.20 | 382.60 | 388.90 |
| Chromium | **Rattlebuild** | 744.50 | 19.20 | 20.60 | 157.10 |

[复跑方法](benchmark/README.md) · [缓存与内存](docs/guide.zh-CN.md#构建复用与内存)

</details>

以上为仓库源码实测，npm 预览版 dev.84 尚未包含这些优化。对照 esbuild 0.28.2，[直接检查](test/upstream/README.md#esbuild-0282-compatibility-update)通过 16,819 / 16,828，覆盖仍不完整。完整版 gzip 超过 200 KB 目标。

[MIT](LICENSE) · [发布记录](https://github.com/renaesop/rattlebuild/releases) · [MoonBit ES 模块链接器](https://github.com/renaesop/rattlebuild/tree/moonbit-esm/moonbit)
