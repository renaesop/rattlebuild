# Rattlebuild

[在线试用](https://renaesop.github.io/rattlebuild/) · [英文文档](README.md) · [发布文件](https://github.com/renaesop/rattlebuild/releases)

用 Rattle 实现的轻量级 JavaScript 和 TypeScript 转换器，可在浏览器和 Node.js 中运行。词法分析、语法解析、类型擦除、模块记录和代码输出都在 Wasm 中完成。JavaScript 负责加载模块和连接内存中的文件。

## 试用

需要 Node.js 20 或更高版本。仓库附带编译好的 Wasm，示例无需安装依赖。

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

- `transform` 支持常见表达式、函数、部分控制流、基本类型标注、接口、类型别名和纯类型导入。压缩会移除注释和多余空白，包括许可证注释。
- `build` 支持一个入口，按相对路径打包内存中的 JS 和 TS 文件。支持具名导入、仅有副作用的导入和稳定的具名常量或函数导出。详见[双文件示例](examples/demo.mjs)。
- 每个文件上限 256 KiB。暂不支持 JSX、正则字面量、复杂类型、模板插值、循环依赖、插件、摇树优化或完整的 esbuild API。请使用受支持的有效源码，超出范围的输入可能报错或产生语义差异。

## 体积与验证

Wasm 为 115,172 字节，相比 `esbuild-wasm@0.28.2` 的 13,978,850 字节小 99.18%。加上加载代码后，分别压缩两个文件，共计 49,624 字节。功能范围有明显差异，体积数据不能推断速度或兼容性。

运行 `npm ci --ignore-scripts` 后，可用 `npm test` 执行测试，用 `npm run size` 复算体积。源码重建需要支持 AVX2 的 x86-64 Linux，详见[构建说明](README.md#build-from-source)。本项目使用社区 Wasm 后端，未做形式化证明。

原创代码采用 [MIT 许可证](LICENSE)。上游组件见 [NOTICE](NOTICE)。
