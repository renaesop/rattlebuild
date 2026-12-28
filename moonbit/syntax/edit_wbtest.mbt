///|
fn edit_input(body : String) -> String {
  Json({
    "entry": Json("page.tsx"),
    "files": Json({
      "page.tsx": "import { p } from './price'; export default <b>{p}</b>;",
      "price.ts": body,
    }),
  }).stringify()
}

///|
test "the untouched TSX packet is retained and only the price changes" {
  let memo = new_state()
  let a = edit_input("export const p: number = 130;")
  let b = edit_input("export const p: number = 330;")
  let state = Some(memo)
  assert_eq(compile_with(a, state), compile(a))
  let initial = memo.packets
  assert_eq(initial.length(), 2)
  assert_eq(compile_with(b, state), compile(b))
  assert_true(physical_equal(initial["page.tsx"], memo.packets["page.tsx"]))
  assert_true(!physical_equal(initial["price.ts"], memo.packets["price.ts"]))
  assert_true(memo.packets["price.ts"].1.contains("330"))
}

///|
test "failed graph and parse edits leave the last good snapshot intact" {
  let memo = new_state()
  let a = edit_input("export const p = 5;")
  let state = Some(memo)
  let expected = compile_with(a, state)
  let original = memo.packets
  for
    bad in [
      "not-json",
      edit_input("export const p = ;"),
      edit_input("import {v} from './missing'; export const p=v;"),
      (
        #|{"entry":"page.tsx","files":{"page.tsx":"export default <i/>;","page.tsx":""}}
      ),
    ] {
    let diagnostic = compile_with(bad, state)
    assert_eq(diagnostic, compile(bad))
    assert_true(diagnostic.contains("\"error\""))
    assert_true(!diagnostic.contains("\"files\""))
    assert_true(physical_equal(original, memo.packets))
  }
  assert_eq(compile_with(a, state), expected)
  assert_true(physical_equal(original["price.ts"], memo.packets["price.ts"]))
}

///|
test "same source resolves against the current file list after rename and ambiguity" {
  let edit = make_compiler()
  let input = edit_input("export const p = 2;")
  let first = edit(input)
  let conflict =
    #|{"entry":"page.tsx","files":{"page.tsx":"import { p } from './price'; export default <b>{p}</b>;","price.ts":"export const p = 2;","price.js":"export const p = 4;"}}
  let renamed =
    #|{"entry":"page.tsx","files":{"page.tsx":"import { p } from './price'; export default <b>{p}</b>;","price.js":"export const p = 4;"}}
  assert_true(edit(conflict).contains("ambiguous"))
  assert_eq(edit(renamed), compile(renamed))
  assert_true(edit(renamed).contains("price.js"))
  assert_eq(edit(input), first)
}

///|
test "only the latest reachable files are retained" {
  let memo = new_state()
  let state = Some(memo)
  let input = edit_input("export const p = 2;")
  let first = compile_with(input, state)
  let isolated =
    #|{"entry":"ok.js","files":{"ok.js":"export const a=0;","price.ts":"!! invalid"}}
  assert_eq(compile_with(isolated, state), compile(isolated))
  assert_eq(memo.packets.length(), 1)
  assert_true(memo.packets.contains("ok.js"))
  assert_eq(compile_with(input, state), first)
  assert_eq(memo.packets.length(), 2)
  assert_true(!memo.packets.contains("ok.js"))
}

///|
test "independent editors and identical paths do not share code" {
  let left = make_compiler()
  let right = make_compiler()
  let x = edit_input("export const p: number = 0;")
  let y = edit_input("export const p: number = 1;")
  for _ in 0..<3 {
    assert_eq(left(x), compile(x))
    assert_eq(right(y), compile(y))
    assert_true(left(edit_input("export x;")).contains("\"error\""))
    assert_eq(right(y), compile(y))
  }
}
