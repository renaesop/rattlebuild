///|
fn paths(out : EntryRoute) -> Array[String] {
  out.visits.map(v => "\{v.source}:\{v.parent}:\{v.depth}")
}

///|
test "page and admin do not share their initial set" {
  let out = assemble({
    roots: ["page.js", "admin.js"],
    files: [
      fixture("admin.js", "./view", false),
      fixture("page.js", "./view", true),
      fixture("view.js", "./format", false),
      fixture("format.js", "", false),
      fixture("unused.js", "", false),
    ],
  })
  assert_eq(paths(out.routes[0]), [
    "page.js::0", "view.js:page.js:1", "format.js:view.js:1",
  ])
  assert_eq(paths(out.routes[1]), [
    "admin.js::0", "view.js:admin.js:0", "format.js:view.js:0",
  ])
  assert_eq(out.omitted, ["unused.js"])
  assert_true(out.files.iter().all(f => f.initial))
}

///|
test "a later static import wins even if there is a shorter dynamic edge" {
  let out = assemble({
    roots: ["a.js"],
    files: [
      {
        path: "a.js",
        code: "./c ./b ./c",
        refs: [
          { lo: 0, hi: 3, spec: "./c", deferred: true, sideEffect: None, },
          { lo: 4, hi: 7, spec: "./b", deferred: false, sideEffect: None, },
          { lo: 8, hi: 11, spec: "./c", deferred: true, sideEffect: None, },
        ],
      },
      fixture("b.js", "./c", false),
      fixture("c.js", "./a", true),
    ],
  })
  assert_eq(paths(out.routes[0]), ["a.js::0", "b.js:a.js:0", "c.js:b.js:0"])
}

///|
test "nested dynamic imports with a back edge" {
  let out = assemble({
    roots: ["a.js"],
    files: [
      fixture("a.js", "./b", true),
      fixture("b.js", "./c", true),
      fixture("c.js", "./d", false),
      fixture("d.js", "./b", true),
    ],
  })
  assert_eq(paths(out.routes[0]), [
    "a.js::0", "b.js:a.js:1", "c.js:b.js:2", "d.js:c.js:2",
  ])
}

///|
test "retain only one parent for each node of a 3001-file dynamic chain" {
  let files : Array[Module] = []
  for i in 0..<3000 {
    files.push(fixture("\{i}.js", "./\{i+1}", true))
  }
  files.push(fixture("3000.js", "", false))
  let out = assemble({ roots: ["0.js"], files, })
  let v = out.routes[0].visits
  assert_eq(v.length(), 3001)
  assert_eq(v[3000].parent, "2999.js")
  assert_eq(v[3000].depth, 3000)
}
