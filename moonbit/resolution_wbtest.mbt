///|
/// Resolution tests for two common layouts of generated component trees.
/// Implementation and tests assisted by OpenAI Codex.
test "barrel export resolves .js to TSX and keeps a lazy route" {
  let result = assemble({
    roots: ["app/main.ts"],
    files: [
      fixture("app/main.ts", "./ui", true),
      fixture("app/ui/index.ts", "./card.js", false),
      fixture("app/ui/card.tsx", "../main.js", false),
      fixture("unrelated/index.js", "", false),
    ],
  })
  assert_eq(result.omitted, ["unrelated/index.js"])
  assert_eq(result.routes[0].visits.map(v => v.source), [
    "app/main.ts", "app/ui/index.ts", "app/ui/card.tsx",
  ])
  assert_eq(result.routes[0].visits.map(v => v.depth), [0, 1, 1])
  assert_eq(result.files[1].links, ["app/main.ts"])
}

///|
test "priority is stable regardless of insertion order" {
  let files = ["ui/index.ts", "ui.tsx", "ui.js", "ui.ts", "ui/index.tsx"]
  let plan = start(["ui.js"], files)
  assert_eq(resolve_path("a.ts", "./ui.js", plan.all), "ui.js")
  assert_eq(resolve_path("a.ts", "./ui.tsx", plan.all), "ui.tsx")
  let shadow = start(["root.ts"], [
    "root.ts", "ui/index.ts", "ui/index.tsx", "ui.ts",
  ])
  assert_eq(resolve_path("root.ts", "./ui", shadow.all), "ui.ts")
  assert_eq(resolve_path("root.ts", "./ui.js", shadow.all), "ui.ts")
}

///|
test "ambiguity identifies the importer and the two source names" {
  for
    (spec, a, b) in [
      ("./view.js", "view.ts", "view.tsx"),
      ("./view", "view/index.mjs", "view/index.ts"),
      ("./view", "view.js", "view.tsx"),
    ] {
    let plan = start(["a.ts"], ["a.ts", b, a])
    let message = try {
      ignore(resolve_path("a.ts", spec, plan.all))
      ""
    } catch {
      Bad(reason) => reason
    }
    assert_eq(message, "a.ts: ambiguous \{spec}: \{a} or \{b}")
  }
}

///|
test "keep raw, declaration and unsupported paths out of new tiers" {
  let plan = start(["app.js"], [
    "app.js", "a.ts", "dir/index.tsx", "x.d.ts", "box.css/index.js", "bare/index.js",
  ])
  for
    (spec, raw) in [
      ("./dir", true),
      ("./a.js", true),
      ("./x.d.js", false),
      ("./box.css", false),
      ("./dir/", false),
      ("./dir/.", false),
      ("./dir/..", false),
      ("../a.js", false),
      ("bare", false),
    ] {
    let rejected = try {
      ignore(resolve_path("app.js", spec, plan.all, raw~))
      false
    } catch {
      Bad(_) => true
    }
    assert_true(rejected)
  }
  assert_eq(resolve_path("app.js", "./a", plan.all, raw=true), "a.ts")
}
