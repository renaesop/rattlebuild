///|
fn fixture(path : String, spec : String, deferred : Bool) -> Module {
  {
    path,
    code: spec,
    refs: if spec.is_empty() {
      []
    } else {
      [{ lo: 0, hi: spec.length(), spec, deferred, sideEffect: None, }]
    },
  }
}

///|
test "take a parent path and infer a unique extension" {
  let out = assemble({
    roots: ["app/start.ts"],
    files: [
      fixture("app/start.ts", "../util", false),
      fixture("util.js", "", false),
    ],
  })
  let start = out.files.filter(f => f.source == "app/start.ts")[0]
  let dep = out.files.filter(f => f.source == "util.js")[0]
  assert_eq(out.entry, start.name)
  assert_eq(start.code, "./" + dep.name)
  assert_true(dep.initial)
  assert_true(out.files[1].initial)
}

///|
test "shared leaf reached first by dynamic edge and next by static edge" {
  let out = assemble({
    roots: ["a.js", "b.js"],
    files: [
      fixture("a.js", "./c", true),
      fixture("b.js", "./c", false),
      fixture("c.js", "", false),
    ],
  })
  assert_eq(out.entries, ["m0.mjs", "m1.mjs"])
  assert_eq(out.files.length(), 3)
  assert_true(out.files[2].initial)
}

///|
test "cycle and orphan" {
  let out = assemble({
    roots: ["a.js"],
    files: [
      fixture("b.js", "./a", false),
      fixture("a.js", "./b", true),
      fixture("z.js", "", false),
    ],
  })
  assert_eq(out.files.length(), 2)
  assert_false(out.files[1].initial)
  assert_eq(out.omitted, ["z.js"])
}

///|
test "reject malformed edge and malformed JSON" {
  assert_true(link("not json").contains("invalid module data"))
  assert_true(
    link(
      (
        #|{"roots":["a.js"],"files":[{"path":"a.js","code":"xyz","refs":[{"lo":0,"hi":8,"spec":"./bad.js","deferred":false}]}]}
      ),
    ).contains("invalid source span"),
  )
}

///|
test "no stack recursion on a long chain" {
  let files : Array[Module] = []
  for i in 0..<2000 {
    files.push(fixture("\{i}.js", "./\{i+1}.js", false))
  }
  files.push(fixture("2000.js", "", false))
  let out = assemble({ roots: ["0.js"], files, })
  assert_eq(out.files.length(), 2001)
}
