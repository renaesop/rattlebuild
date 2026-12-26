///|
test "bare specifiers can map to files but never rewrite relative or remote paths" {
  for
    name in [
      "react", "react/jsx-runtime", "@/labels", "@org/widget", "lib.v2/x_y",
    ] {
    assert_true(valid_binding_name(name))
  }
  for
    name in [
      "", "./x", "../x", "/x", "x/../y", "x//y", "@org", "@", "x/", "file:///tmp/a",
      "https://x", "node:fs", "lib/*", "lib?x",
    ] {
    assert_false(valid_binding_name(name))
  }
}

///|
test "an unused alias does not read a draft and two edges share one module" {
  let p = start(["a.jsx", "b.jsx"], [
    "a.jsx", "b.jsx", "ui/core.js", "draft.jsx",
  ])
  bind_imports(p, [
    { name: "react", file: "ui/core.js", },
    { name: "react/jsx-runtime", file: "ui/core.js", },
    { name: "@/draft", file: "draft.jsx", },
  ])
  accept(p, fixture("a.jsx", "react", true))
  accept(p, fixture("b.jsx", "react/jsx-runtime", false))
  accept(p, fixture("ui/core.js", "", false))
  let result = finish(p)
  assert_eq(result.files.length(), 3)
  assert_eq(result.omitted.length(), 1)
  assert_eq(result.omitted[0], "draft.jsx")
  assert_eq(result.routes[0].visits[1].depth, 1)
  assert_eq(result.routes[1].visits[1].depth, 0)
  assert_true(result.files[2].initial)
}

///|
test "invalid maps stop before requesting any source text" {
  for
    (file, name, reason) in [
      ("missing.js", "react", "missing alias target"),
      ("a.jsx", "./react", "invalid import alias"),
      ("a.jsx", "react", "duplicate import alias"),
    ] {
    let plan = start(["a.jsx"], ["a.jsx"])
    let problem = try {
      bind_imports(plan, [{ name, file, }, { name, file, }])
      ""
    } catch {
      Bad(message) => message
    }
    assert_true(problem.has_prefix(reason))
    assert_eq(plan.cursor, 0)
  }
}

///|
test "the part after a package name must be listed explicitly" {
  let p = start(["a.jsx"], ["a.jsx", "tree.js"])
  bind_imports(p, [{ name: "react", file: "tree.js", }])
  let reason = try {
    accept(p, fixture("a.jsx", "react/jsx-runtime", false))
    ""
  } catch {
    Bad(message) => message
  }
  assert_true(reason.contains("relative imports required"))
  assert_eq(p.cursor, 0)
}

///|
test "host imports must be exact, unambiguous and never relative" {
  for name in ["react", "./runtime", "node:fs", "//cdn", "@/missing/../tree"] {
    let p = start(["a.js"], ["a.js"])
    bind_imports(p, [{ name: "react", file: "a.js", }])
    let stopped = try {
      bind_host(p, [name])
      false
    } catch {
      Bad(_) => true
    }
    assert_true(stopped)
  }
}

///|
test "report only host imports from reachable source files" {
  let p = start(["a.js"], ["a.js", "draft.js"])
  bind_host(p, ["react", "react/jsx-runtime"])
  accept(p, fixture("a.js", "react/jsx-runtime", false))
  let result = finish(p)
  assert_eq(result.external.length(), 1)
  assert_eq(result.external[0], "react/jsx-runtime")
  assert_eq(result.files[0].code, "react/jsx-runtime")
  assert_eq(result.files[0].links.length(), 0)
}
