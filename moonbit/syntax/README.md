# 从源文件到 ES 模块

这个入口为小型组件预览而写。输入是虚拟目录内的源码字符串。输出是可导入的 ES 模块和依赖图。它可以从只含 MoonBit 源码与包描述文件的目录编译出原生程序。流程中没有读取 Rattlebuild 的 Wasm、已有链接器产物、第三方词法库或 npm 依赖。

| 工作 | 入口 |
| --- | --- |
| 读取源码，跳过注释，保留字符串和行列位置 | [scan.mbt](scan.mbt) |
| 按优先级解析表达式，读取并擦除类型，生成保留短路求值的 JS | [expr.mbt](expr.mbt) |
| 区分标签、属性、嵌套元素、文本与表达式，输出经典 h 调用 | [jsx.mbt](jsx.mbt) |
| 生成代码，按新代码计算 import 位置，逐个编译所需模块 | [compile.mbt](compile.mbt) |
| 解析文件路径，改写引用，输出 ESM | [session.mbt](../session.mbt) 和 [graph.mbt](../graph.mbt) |
| 将一份 JSON 作为命令行参数传入，输出结果或诊断 | [main.mbt](../cmd/compile/main.mbt) |

## 原生程序

下列命令从仓库的 moonbit 目录运行。使用 MoonBit 0.1.20261218、macOS ARM64 和系统 C 工具链测试。只需构建 native 就能编译示例，无需 Node。仅将小份非敏感样例放在命令行，参数可能被其他进程看见。

~~~sh
moon build --target native --release
BIN=./_build/native/release/build/cmd/compile/compile.exe
"$BIN" '{"entry":"x.ts","files":{"x.ts":"export const price: number = offer() ?? 9;"}}'
"$BIN" "$(cat syntax/tickets.json)"
"$BIN" '{"entry":"bad.tsx","files":{"bad.tsx":"export default <b>hi</i>;"}}'
~~~

第一条生成无类型标注的代码。传给箭头函数的 offer() 只计算一次，只有 null 或 undefined 才取 9。示例只编译，offer 由使用方提供。第二条编译三份源码，输出入口和相互引用的模块。第三条故意触发错误，报告 bad.tsx 的位置并返回退出码 1。

## 检查生成结果

~~~sh
moon test --target all
moon build --target js,native --release
node syntax/proof.mjs
node syntax/preview.mjs Ticket.html
~~~

[proof.mjs](proof.mjs) 在导入编译器前关闭当前进程的 WebAssembly。它逐项比较 MoonBit 原生版与 JS 版返回的对象，再让 Node 运行输出的模块。表达式参照由 Node 直接执行原始 JS 得到。脚本只执行随附测试，不接收外部代码。计时范围为预热后同一份三文件输入的编译与链接，包含 JSON 读取与输出，排除构建工具链、磁盘写入及模块运行。

[船票示例](tickets.json) 有两张成人票，单价 18 元。儿童票未定价时按 9 元计，合计 45 元。免费时合计 36 元，定为 6.50 元时合计 42.50 元。票面组件来自实际执行生成模块的返回值。示例的标题在属性展开后覆盖默认值，字符引用显示为 &、· 和 ¥。价格和票种放在同一 JSX 片段里，由预览端展开为两个相邻元素。预览文件需要使用新路径。浏览器端只对内置样例中的两个静态依赖做 Blob URL 映射。编辑后想验证任意其他模块，请用上面的原生入口。

## 连续编辑时复用转换结果

打开刚构建的 Ticket.html，拖动儿童票价。预览器会改动 prices.ts 并调用同一个编译会话。点「核对全量构建」，可以对照本次返回的完整字符串。选择「错配标签」会清空旧票价并显示错误。再次拖动即可恢复。

在 Node 22.22 或更新版本，从 moonbit 目录运行下面的示例。调用者只提供源码和相对路径。每个编辑器单独创建一个同步编译函数。用完后释放它的引用。

~~~js
import {createCompiler, compileProject} from './_build/js/release/build/syntax/syntax.js'
const edit = createCompiler()
for (const price of [900, 0, 650]) {
  const raw = JSON.stringify({entry:'main.ts', files:{
    'main.ts':'import { cents } from "./price"; export default cents / 100;',
    'price.ts':'export const cents: number = ' + price + ';'
  }})
  const result = edit(raw)
  if (result !== compileProject(raw)) throw Error('outputs differ')
  console.log(JSON.parse(result).files)
}
~~~

MoonBit 入口是 make_compiler()。同一路径内容逐字相同时，复用其上次生成的代码和引用位置。每次从当前文件列表重新解析引用，所以同名候选和文件删除都能触发诊断。上一次成功时可达的文件才会保留，编译错误不覆盖它们。项目 JSON 仍需解码，改动所有组件时复用价值有限。

运行 `node syntax/edit-bench.mjs` 可以实测 3 和 65 个文件的组件看板。分别修改首张卡片、修改所有卡片、保持源码不变。每组先热身 12 对，再交替先后顺序测量 100 对。每次核对全量与增量输出逐字一致，最后在 Node 中加载并核对各组末次生成的全部票价。计时从传入 JSON 字符串计至返回结果，含类型擦除、JSX 转换、重建依赖图与输出编码，不含准备输入、写盘和执行生成模块。脚本会关闭当前进程的 WebAssembly。


## 当前边界

- JS 支持 const、单 return 命名函数、表达式箭头函数、调用、成员访问、简单对象、数组、条件表达式、常用算术比较和逻辑运算。将空值合并运算符降级，不负责把所有现代 JS 编译到 ES5。
- TS 支持变量、参数及返回值的类型标注、简单 interface、type 别名、联合、数组、泛型引用和显式 import type。仅擦除类型，无类型检查。需要语句分号。标识符限 ASCII，字符串和 JSX 文本支持中文。
- JSX 使用调用方提供的 h，支持嵌套、组件、布尔属性和花括号表达式。片段写为 `<></>`，调用方还须提供 `Fragment`。支持子节点注释和按顺序求值的 `{...props}`，需运行环境支持对象展开。直接重复同名属性报错。文本和引号属性支持 `amp`、`quot`、`apos`、`lt`、`gt`、`nbsp` 以及十进制、以小写 x 起头的十六进制字符引用。未实现完整 HTML 实体表或自动运行时。
- 模块使用相对路径、命名导入或副作用导入。支持命名声明导出与默认表达式导出。未支持类、装饰器、模板字面量、正则字面量、动态导入、任意函数体或完整 ECMAScript 校验。每个模块至多 131072 个 UTF-16 单元，递归深度与表达式链长度也有限制。
- 原有通用适配器仍可使用 Rattle Wasm。这个独立入口不会在失败时回退，也不声称覆盖原编译器的完整语法。旧版平台跑分不适用于这个入口。

使用 OpenAI Codex 辅助开发与验证，沿用本仓库 MIT 许可。
