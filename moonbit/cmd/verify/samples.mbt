// Inputs only. Snapshot the two checked-in samples after TS/JSX lowering.
// The graph, routes, filenames and new import strings are built at run time.

///|
fn example() -> Sample {
  let modules : Map[String, String] = {
    "app/main.ts": (
      #|{"path":"app/main.ts","code":"import { total } from \"../lib/money\";\nexport const due = total([12, 30]);\nexport const receipt = () => import(\"./receipt.ts\");\n","refs":[{"lo":23,"hi":35,"spec":"../lib/money","deferred":false,"sideEffect":false},{"lo":111,"hi":123,"spec":"./receipt.ts","deferred":true,"sideEffect":false}]}
    ),
    "lib/money.ts": (
      #|{"path":"lib/money.ts","code":"export function total(lines) {\n  return lines.reduce((a, b) => a + b, 0);\n}\n","refs":[]}
    ),
    "app/receipt.ts": (
      #|{"path":"app/receipt.ts","code":"import { total } from \"../lib/money\";\nexport function format(lines) {\n  return \"USD \" + total(lines).toFixed(2);\n}\n","refs":[{"lo":23,"hi":35,"spec":"../lib/money","deferred":false,"sideEffect":false}]}
    ),
  }
  {
    directory: (
      #|{"roots":["app/main.ts"],"names":["app/main.ts","lib/money.ts","app/receipt.ts","app/unused.js"],"bindings":[],"external":[],"packages":[]}
    ),
    modules,
  }
}

///|
fn card() -> Sample {
  let modules : Map[String, String] = {
    "Status.jsx": (
      #|{"path":"Status.jsx","code":"import { jsx, jsxs } from \"react/jsx-runtime\";\nimport { label } from \"@/labels\";\nexport function Status({ count }) {\n  return /* @__PURE__ */ jsxs(\"section\", { className: \"card\", children: [\n    /* @__PURE__ */ jsx(\"b\", { children: label }),\n    /* @__PURE__ */ jsx(\"span\", { children: count })\n  ] });\n}\n","refs":[{"lo":27,"hi":44,"spec":"react/jsx-runtime","deferred":false,"sideEffect":false},{"lo":70,"hi":78,"spec":"@/labels","deferred":false,"sideEffect":false}]}
    ),
    "ui/tree.js": (
      #|{"path":"ui/tree.js","code":"// Fixture for the demo. Returns plain data, without a DOM or React.\nexport const Fragment = Symbol.for('demo.fragment')\nexport function jsx(type, props, key) {\n  if (type === Fragment) return props.children\n  if (typeof type === 'function') return type(props)\n  return { type, props, key }\n}\nexport const jsxs = jsx\nexport function createElement(type, attrs, ...kids) {\n  const { key, ...props } = attrs || {}\n  if (kids.length) props.children = kids.length === 1 ? kids[0] : kids\n  return jsx(type, props, key)\n}\nexport default { createElement, Fragment }","refs":[]}
    ),
    "labels.js": (
      #|{"path":"labels.js","code":"export const label='待处理';","refs":[]}
    ),
  }
  {
    directory: (
      #|{"roots":["Status.jsx"],"names":["Status.jsx","labels.js","ui/tree.js","Draft.jsx"],"bindings":[{"name":"react/jsx-runtime","file":"ui/tree.js"},{"name":"react","file":"ui/tree.js"},{"name":"@/labels","file":"labels.js"}],"external":[],"packages":[]}
    ),
    modules,
  }
}
