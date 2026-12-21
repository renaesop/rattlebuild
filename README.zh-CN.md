# Rattlebuild

[在线试用](https://renaesop.github.io/rattlebuild/) · [英文文档](README.md) · [发布文件](https://github.com/renaesop/rattlebuild/releases)

用 Rattle 实现的轻量级 JavaScript 和 TypeScript 转换器，可在浏览器和 Node.js 中运行。词法分析、语法解析、类型擦除、JSX 转换、Tree Shaking、源码映射和代码输出都在 Wasm 中完成。JavaScript 负责加载模块和连接内存中的文件。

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

## 支持范围

[解析器规范对照表](docs/parser-specs.md)列出 ECMA-262 与 W3C CSS 规范的具体条款、对应的 Rattle 源码及回归测试。

- `transform` 支持 JS、TS、JSX、TSX、JSON、文本和基础 CSS。支持类和私有字段、生成器、正则、模板插值、解构、泛型及部分条件类型。支持映射类型、模板字面量类型、类型导入、重载声明擦除和构造函数参数属性。派生类的参数属性目前要求构造函数内有直接的 `super()` 调用。JSX 使用经典 React 工厂。JS 和 TS 可生成 Source Map。Rattle 编译器支持部分基础值比较、一元表达式和字符串拼接的常量折叠。
- CSS 支持嵌套规则、关键帧、自定义属性、媒体查询、数学表达式和 URL。使用 `charset: "ascii"` 转义非 ASCII 字符，使用 `preserveFormatting: true` 保留原文。文件结束时遇到未闭合的块或函数会保留内容并警告，部分括号不匹配和字符串错误仍会中断转换。
- `build` 接收标准输入或虚拟文件。支持多入口、默认和具名导入导出、命名空间、再导出、相对路径和目录入口。可输出 ESM、CommonJS 或 IIFE。副作用导入的 CSS 会单独输出。
- 打包默认开启保守的 Tree Shaking。转换单个文件时可设置 `treeShaking: true`。压缩会移除空白和注释，包括许可证注释。保留必要的许可声明。
- 浏览器及 Node.js 共用一份 Wasm。提供 `transformSync`、`buildSync` 和 `stop()`。命令行支持标准输入或单个入口，读取范围限制在工作目录内。

```sh
printf 'const n: number = 42' | node bin/rattlebuild.mjs --loader=ts --minify
node bin/rattlebuild.mjs main.ts --bundle --format=esm --outfile=out/app.js
```

每个源文件上限 256 KiB。使用 ASCII 标识符。当前导出是快照，尚未支持循环依赖、实时绑定、完整的语法降级、插件或全部 esbuild 选项。部分语法可能报错或产生语义差异，请勿将编译器用于验证不受信任的输入。

## 体积与验证

CI 以十进制 KB 计量，要求 gzip 后严格小于 200,000 字节。在 Linux x64 上使用 Node.js 22.22.0 测量，v0.3.0-dev.1 的 Wasm 为 269,836 字节，gzip 后为 112,065 字节。加上单独压缩的 JavaScript 接口共 118,889 字节。不同平台和 zlib 版本的结果可能略有差异。测试归档、命令行和开发工具不进入浏览器包。运行 `npm run size` 可以复算。

[测试归档](test/upstream/)完整保留了 esbuild v0.28.2 提交中的源码、测试、预期结果及快照。运行 `npm test` 检查本项目，运行 `npm run test:upstream` 检查上游兼容性。后者会执行受信任的上游测试代码，需要隔离环境，详见[验证说明](test/upstream/README.md)。

[Linux 测试记录](test/upstream/README.md#v030-dev1-linux-test-run)中 3,993 项通过，4,132 项失败，还有尚未接入的测试。[上游兼容检查](https://github.com/renaesop/rattlebuild/actions/workflows/upstream.yml)会逐项比对，报告缺失的用例和新增回归。在两者清零前，严格检查保持失败。源码重建需要支持 AVX2 的 x86-64 Linux，详见[构建说明](README.md#build-from-source)。本项目使用社区 Wasm 后端，未做形式化证明。

原创代码采用 [MIT 许可证](LICENSE)。上游组件见 [NOTICE](NOTICE)。
