///|
test "a stylesheet reached only through a lazy script is lazy" {
  let style = "./colors.css"
  let out = assemble({
    roots: ["start.js"],
    files: [
      fixture("start.js", "./dialog", true),
      {
        path: "dialog.js",
        code: style,
        refs: [
          {
            lo: 0,
            hi: style.length(),
            spec: style,
            deferred: false,
            sideEffect: Some(true),
          },
        ],
      },
      { path: "colors.css", code: "a { color: red }", refs: [], },
      fixture("draft.css", "", false),
    ],
  })
  assert_eq(out.omitted, ["draft.css"])
  let sheet = out.files.filter(f => f.source == "colors.css")[0]
  assert_false(sheet.initial)
  assert_true(sheet.code.contains("a { color: red }"))
  assert_true(sheet.code.contains("tag.textContent"))
  assert_eq(sheet.links, [])
}

///|
test "a CSS entry fails before scheduling a transform" {
  let next = new_session(
    (
      #|{"names":["a.css"],"roots":["a.css"]}
    ),
  )
  assert_true(next("").contains("expected script entry"))
}

///|
test "fail if a low-level client treats CSS as a JS namespace" {
  let result = link(
    (
      #|{"roots":["a.js"],"files":[{"path":"a.js","code":"./a.css","refs":[{"lo":0,"hi":7,"spec":"./a.css","deferred":false}]},{"path":"a.css","code":"","refs":[]}]}
    ),
  )
  assert_true(result.contains("use a side-effect import"))
}

///|
test "raw CSS cannot add edges from the host project" {
  let result = link(
    (
      #|{"roots":["a.js"],"files":[{"path":"a.js","code":"./a.css","refs":[{"lo":0,"hi":7,"spec":"./a.css","deferred":false,"sideEffect":true}]},{"path":"a.css","code":"./a.js","refs":[{"lo":0,"hi":6,"spec":"./a.js","deferred":false}]}]}
    ),
  )
  assert_true(result.contains("unexpected JS references"))
}
