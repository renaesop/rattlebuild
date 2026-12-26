///|
test "declared roots match complete package names" {
  let p = start(["a.ts"], ["a.ts"])
  bind_packages(p, ["react", "@one/kit"])
  for
    spec in ["react", "react/jsx-runtime", "@one/kit", "@one/kit/mod/index.js"] {
    assert_true(host_package(p, spec))
  }
  for
    spec in [
      "react-dom", "reactive", "react/../x", "react/", "@one/kitten", "@two/kit",
      "@one", "./react", "react//x", "@/kit", "@one/kit?raw",
    ] {
    assert_false(host_package(p, spec))
  }
}

///|
test "only a reachable package reference enters the manifest" {
  let p = start(["a.ts"], ["a.ts"])
  bind_packages(p, ["react", "@one/kit"])
  accept(p, fixture("a.ts", "react/jsx-runtime", false))
  let out = finish(p)
  assert_eq(out.external, ["react/jsx-runtime"])
  assert_eq(out.files[0].code, "react/jsx-runtime")
  assert_eq(out.files[0].links, [])
}

///|
test "local exact aliases have precedence over package roots" {
  let p = start(["a.ts"], ["a.ts", "view.ts"])
  bind_packages(p, ["lib"])
  bind_imports(p, [{ name: "lib/view", file: "view.ts", }])
  accept(p, fixture("a.ts", "lib/view", false))
  accept(p, fixture("view.ts", "", false))
  let out = finish(p)
  assert_true(out.external.is_empty())
  assert_eq(out.files[0].links, ["view.ts"])
}
