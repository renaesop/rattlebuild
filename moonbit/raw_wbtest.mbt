///|
test "raw imports keep the literal source without activating dependencies" {
  let draft = fixture("src/draft.tsx", "./missing", false)
  let result = assemble({
    roots: ["root.js"],
    files: [fixture("root.js", "./src/draft?raw", true), draft],
  })
  assert_eq(result.omitted, [])
  assert_eq(result.files[0].links, ["src/draft.tsx?raw"])
  assert_eq(result.files[1].code, "export default \"./missing\";")
  assert_false(result.files[1].initial)
}

///|
test "one source can be a lazy text asset and a live entry" {
  let result = assemble({
    roots: ["a.js", "b.ts"],
    files: [fixture("a.js", "./b.ts?raw", true), fixture("b.ts", "", false)],
  })
  assert_eq(result.files.length(), 3)
  assert_true(result.files[1].initial)
  assert_false(result.files[2].initial)
}

///|
test "refuse references on a text response" {
  let step = new_session(
    (
      #|{"names":["a.js","b.ts"],"roots":["a.js"]}
    ),
  )
  ignore(step(""))
  let need = step(
    (
      #|{"path":"a.js","code":"./b.ts?raw","refs":[{"lo":0,"hi":10,"spec":"./b.ts?raw","deferred":false}]}
    ),
  )
  assert_true(need.contains("b.ts?raw"))
  let bad = step(
    (
      #|{"path":"b.ts?raw","code":"./a","refs":[{"lo":0,"hi":3,"spec":"./a","deferred":false}]}
    ),
  )
  assert_true(bad.contains("unexpected imports in raw"))
}
