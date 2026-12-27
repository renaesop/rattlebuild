///|
/// A failed edit must never leave the host with a working-looking module.
/// Tests and fixtures prepared with OpenAI Codex.
test "reject invalid project trees before asking the editor for files" {
  for
    (roots, names, expected) in [
      ([], ["a.js"], "entry required"),
      (["a.js", "a.js"], ["a.js"], "duplicate entry: a.js"),
      (["a.js"], ["a.js", "ui//card.jsx"], "invalid source path: ui//card.jsx"),
    ] {
    let next = new_session(Json({ "roots": roots, "names": names }).stringify())
    assert_eq(next(""), Json({ "error": expected }).stringify())
    assert_true(next("").contains("session closed"))
  }
}

///|
test "an unsolicited response closes only its own session" {
  let input =
    #|{"roots":["app.js"],"names":["app.js"]}
  let stale = new_session(input)
  let fresh = new_session(input)
  let reply =
    #|{"path":"app.js","code":"export default 2","refs":[]}
  assert_true(stale(reply).contains("expected start"))
  assert_true(stale("").contains("session closed"))
  assert_eq(fresh(""), "{\"need\":\"app.js\"}")
  assert_true(fresh(reply).contains("export default 2"))
}

///|
#derive(@json.FromJson)
priv struct EditorFile {
  source : String
  name : String
  code : String
}

///|
#derive(@json.FromJson)
priv struct EditorManifest {
  files : Array[EditorFile]
  external : Array[String]
  omitted : Array[String]
}

///|
test "editor links a local override, external and package subpath together" {
  let next = new_session(
    (
      #|{"roots":["app.js"],"names":["app.js","ui.js","draft.jsx"],"bindings":[{"name":"ui/core","file":"ui.js"}],"external":["tools","unused"],"packages":["ui","@app/lib"]}
    ),
  )
  assert_eq(next(""), "{\"need\":\"app.js\"}")
  let request = next(
    (
      #|{"path":"app.js","code":"ui/core tools @app/lib/format","refs":[{"lo":0,"hi":7,"spec":"ui/core","deferred":false},{"lo":8,"hi":13,"spec":"tools","deferred":false},{"lo":14,"hi":29,"spec":"@app/lib/format","deferred":true}]}
    ),
  )
  assert_eq(request, "{\"need\":\"ui.js\"}")
  let result = next(
    (
      #|{"path":"ui.js","code":"export default 1","refs":[]}
    ),
  )
  let out : EditorManifest = @json.from_json(@json.parse(result))
  assert_eq(out.files.length(), 2)
  let app = out.files.filter(f => f.source == "app.js")[0]
  let mapped = out.files.filter(f => f.source == "ui.js")[0]
  assert_eq(app.code, "./" + mapped.name + " tools @app/lib/format")
  assert_eq(out.external.length(), 2)
  assert_true(out.external.contains("@app/lib/format"))
  assert_true(out.external.contains("tools"))
  assert_eq(out.omitted, ["draft.jsx"])
}

///|
test "reject malformed or repeated host packages before scheduling" {
  for
    (names, problem) in [
      (["@bad!/x"], "expected package root: @bad!/x"),
      (["ui/card"], "expected package root: ui/card"),
      (["@ui/lib", "@ui/lib"], "duplicate package: @ui/lib"),
    ] {
    let request = Json({
      "names": ["app.js"],
      "roots": ["app.js"],
      "packages": names,
    })
    let next = new_session(request.stringify())
    assert_eq(next(""), Json({ "error": problem }).stringify())
    assert_true(next("").contains("session closed"))
  }
}

///|
test "report malformed paths, nested queries and CSS modules at the importer" {
  for
    (spec, message) in [
      ("./a%20b", "app.js: unsupported path: ./a%20b"),
      ("./a.js?raw?raw", "unsupported query: ./a.js?raw?raw"),
      ("./a.module.css", "app.js: CSS modules not supported: a.module.css"),
    ] {
    let plan = start(["app.js"], ["app.js", "a.js", "a.module.css"])
    let actual = try {
      accept(plan, fixture("app.js", spec, false))
      ""
    } catch {
      Bad(reason) => reason
    }
    assert_eq(actual, message)
    assert_eq(plan.cursor, 0)
  }
}

///|
test "a pending lazy edge prevents partial output until its module arrives" {
  let plan = start(["app.js"], ["app.js", "view.tsx"])
  accept(plan, fixture("app.js", "./view", true))
  let error = try {
    ignore(finish(plan))
    ""
  } catch {
    Bad(reason) => reason
  }
  assert_eq(error, "missing scheduled module")
  accept(plan, fixture("view.tsx", "", false))
  let done = finish(plan)
  assert_eq(done.files.length(), 2)
  assert_eq(done.files.filter(f => f.source == "app.js")[0].links, ["view.tsx"])
  assert_false(done.files.filter(f => f.source == "view.tsx")[0].initial)
  assert_eq(done.routes[0].visits[1].depth, 1)
}

///|
test "batch link emits fresh code on edit and recovers after a failed import" {
  fn render(label : String) -> String {
    let graph : Json = {
      "roots": ["main.js"],
      "files": [
        {
          "path": "main.js",
          "code": "export * from './lib'",
          "refs": [{ "lo": 15, "hi": 20, "spec": "./lib", "deferred": false }],
        },
        { "path": "lib.js", "code": label, "refs": [] },
      ],
    }
    link(graph.stringify())
  }
  let first = render("export const n = 1")
  let next : EditorManifest = @json.from_json(
    @json.parse(render("export const n = 2")),
  )
  let entry = next.files.filter(f => f.source == "main.js")[0]
  let lib = next.files.filter(f => f.source == "lib.js")[0]
  assert_eq(lib.code, "export const n = 2")
  assert_eq(entry.code, "export * from './" + lib.name + "'")
  assert_true(
    link(
      (
        #|{"roots":["main.js"],"files":[{"path":"main.js","code":"./lib","refs":[{"lo":0,"hi":5,"spec":"./lib","deferred":false}]}]}
      ),
    ).contains("main.js: cannot resolve ./lib"),
  )
  assert_eq(render("export const n = 1"), first)
}
