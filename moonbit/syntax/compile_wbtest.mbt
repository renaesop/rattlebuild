///|
fn rejects(path : String, code : String, want : String) -> Unit raise {
  let error = try {
    ignore(transform(path, code))
    ""
  } catch {
    Invalid(text) => text
  }
  assert_true(error.contains(want), msg=error + " expected " + want)
}

///|
test "standalone JavaScript lowering is hygienic" {
  let r = transform("x.js", "export default get() ?? __rb0;")
  assert_eq(
    r.code,
    "export default ((__rb1) => __rb1 === null || __rb1 === void 0 ? __rb0 : __rb1)(get());\n",
  )
}

///|
test "typed declarations and erased imports" {
  let r = transform(
    "main.ts",
    (
      #|import type { Row } from './unavailable';
      #|export interface Totals { readonly price?: number | null; tags: string[] }
      #|type Store = Array<Row>;
      #|export const sum = (a: number, b: number): number => a + b * 2;
    ),
  )
  assert_eq(r.code, "export const sum = ((a, b) => (a + (b * 2)));\n")
  assert_true(r.refs.is_empty())
}

///|
test "type erasure leaves strings, object keys and ternaries alone" {
  let r = transform(
    "x.ts", "/*:*/const x: string = ': number'; // hello\nexport default {title: true ? x : 'n/a'};",
  )
  assert_eq(
    r.code,
    "const x = ': number';\nexport default ({title: (true ? x : 'n/a')});\n",
  )
}

///|
test "nested JSX elements and conditional component" {
  let r = transform(
    "x.tsx",
    (
      #|export default <main data-ok="yes">票价 {ok ? <Badge paid /> : null}</main>;
    ),
  )
  assert_eq(
    r.code,
    "export default h(\"main\", {\"data-ok\": \"yes\"}, \"票价 \", (ok ? h(Badge, {\"paid\": true}) : null));\n",
  )
}

///|
test "identifier in quoted text is not an edge, offsets use emitted UTF-16" {
  let r = transform(
    "x.ts", "const s: string = \"车票🚉 import './fake'\"; import { value as x } from './real';",
  )
  assert_eq(r.refs.length(), 1)
  let edge = r.refs[0]
  assert_eq(r.code[edge.lo:edge.hi].to_owned(), "./real")
  assert_false(edge.sideEffect)
}

///|
test "source sessions ask only for reachable modules" {
  let out = compile(
    (
      #|{"entry":"a.ts","files":{"a.ts":"import {x} from './b'; export default x;","b.ts":"export const x: number = 2;","scratch.ts":"** bad draft"}}
    ),
  )
  assert_true(out.contains("\"omitted\":[\"scratch.ts\"]"))
  assert_true(out.contains("export const x = 2;"))
  assert_false(out.contains("./b"))
}

///|
test "reject erased and transformed syntax in the wrong loader" {
  rejects("a.js", "const x: number = 2;", "expected '='")
  rejects("a.ts", "export default <p/>;", "expected identifier")
  rejects("a.css", "p {color:red}", "unsupported input")
}

///|
test "wrong tag and broken input carry source location" {
  rejects(
    "a.tsx", "// 🎫\r\nexport default <p>hi</b>;", "a.tsx:2:24: expected </p>",
  )
  rejects("a.js", "export default 'broken;", "unclosed string")
  rejects("a.ts", "export default 42; /*", "unclosed comment")
  rejects("a.ts", "const n: = 1;", "expected type")
  rejects("a.tsx", "export default <i>", "unclosed JSX")
  rejects("a.tsx", "export default <i a a/>;", "duplicate")
}

///|
test "no accidental semantics from unsupported grammar" {
  rejects("a.js", "export function f(){return\n 5;}", "newline after return")
  rejects("a.ts", "export default a ?? b && c;", "group ??")
  rejects("a.ts", "export default a || b ?? c;", "group ??")
  rejects("a.ts", "export default eval('x');", "reserved")
  rejects("a.ts", "import {x} from 'react';", "relative")
  rejects(
    "a.ts",
    "export default " + "(".repeat(101) + "1" + ")".repeat(101) + ";",
    "nesting limit",
  )
}

///|
test "fail closed, malformed project or bad module cannot return stale code" {
  for
    bad in [
      "{}", "{\"entry\":\"a.js\",\"files\":{\"a.js\":\"ok\",\"a.js\":\"\"}}", "{\"entry\":\"a.js\",\"files\":{\"a.js\":\"import './missing';\"}}",
      "{\"entry\":\"a.js\",\"files\":{\"a.js\":\"export default (5;\"}}",
    ] {
    let out = compile(bad)
    assert_true(out.contains("\"error\""))
    assert_false(out.contains("\"files\""))
  }
}

///|
test "rest children, generic followed by equals and JavaScript greater-or-equal" {
  let r = transform(
    "x.ts", "export const list:Array<number>=[]; const f = (...xs: number[]) => xs.length >= 3;",
  )
  assert_eq(
    r.code,
    "export const list = [];\nconst f = ((...xs) => ((xs).length >= 3));\n",
  )
  rejects("a.js", "function bad(...a,b){return b;}", "expected ')'")
}

///|
test "fragment opening and closing must agree including nested fragments" {
  let m = transform("x.tsx", "export default <><><b/></><Badge /></>;")
  assert_eq(
    m.code,
    "export default h(Fragment, null, h(Fragment, null, h(\"b\", null)), h(Badge, null));\n",
  )
  rejects("x.tsx", "export default <></b>;", "expected </>")
  rejects("x.tsx", "export default <b></>;", "expected </b>")
  rejects("x.tsx", "export default <>;", "unclosed JSX")
  rejects("x.ts", "export default <></>;", "expected identifier")
}

///|
test "spread interleaves with explicit properties" {
  let m = transform(
    "x.jsx", "export default <a {...one()} hidden {...two()} aria-busy={false} />;",
  )
  assert_eq(
    m.code,
    "export default h(\"a\", {...one(), \"hidden\": true, ...two(), \"aria-busy\": false});\n",
  )
  rejects("x.tsx", "export default <a {extra} />;", "expected ...")
  rejects("x.tsx", "export default <a {...} />;", "identifier")
  rejects("x.tsx", "export default <a {...x} n n/>;", "duplicate")
  rejects("x.tsx", "export default <i __proto__ {...x}/>;", "unsupported JSX")
}

///|
test "JSX decodes once and expression strings stay literal" {
  let m = transform(
    "x.jsx", "export default <i title='&quot;&apos;'>&lt;&gt; &amp;lt; A&B {\"&amp;\"}</i>;",
  )
  assert_eq(
    m.code,
    "export default h(\"i\", {\"title\": \"\\\"'\"}, \"<> &lt; A&B \", \"&amp;\");\n",
  )
}

///|
test "numeric references include high Unicode and survive whitespace folding" {
  let m = transform(
    "x.tsx", "export default <p>&#x1F50B; &#128267;\r\n  电量&#32; \n  &nbsp;&#10;电池</p>;",
  )
  assert_eq(
    m.code,
    "export default h(\"p\", null, \"🔋 🔋 电量  \u{00a0}\\n电池\");\n",
  )
  let tabs = transform("x.tsx", "export default <i>a\tb</i>;")
  assert_eq(tabs.code, "export default h(\"i\", null, \"a\\tb\");\n")
}

///|
test "entities report original position and reject invalid Unicode" {
  rejects("x.tsx", "export default <i>\r\n  &#xD800;</i>;", "x.tsx:2:3:")
  rejects("x.tsx", "export default <p title='a &unknown;'/>;", "x.tsx:1:28:")
  for
    entity in [
      "&#x110000;", "&#999999999999999999999;", "&#x;", "&#xZZ;", "&#;", "&#57343;",
    ] {
    rejects(
      "x.tsx",
      "export default <p>" + entity + "</p>;",
      "character reference",
    )
  }
}

///|
test "child comments do not create an extra child or eat the next token" {
  let a = transform(
    "x.tsx", "export default <b>{/* } </b> */}ok{} { // skip \n }{get()}</b>;",
  )
  assert_eq(a.code, "export default h(\"b\", null, \"ok\", \" \", get());\n")
  rejects("x.tsx", "export default <p key={/* absent */} />;", "identifier")
  rejects("x.tsx", "export default <b>{/*", "unclosed comment")
}
