///|
priv struct Sample {
  directory : String
  modules : Map[String, String]
}

///|
#derive(@json.FromJson)
priv struct Frame {
  need : String?
  error : String?
}

///|
#derive(@json.FromJson)
priv struct Output {
  entry : String
  files : Array[File]
  routes : Array[Route]
  omitted : Array[String]
  external : Array[String]
}

///|
#derive(@json.FromJson)
priv struct File {
  source : String
  name : String
  code : String
  initial : Bool
  links : Array[String]
}

///|
#derive(@json.FromJson)
priv struct Route {
  root : String
  visits : Array[Visit]
}

///|
#derive(@json.FromJson)
priv struct Visit {
  source : String
  parent : String
  depth : Int32
}

///|
/// Give the public linker only the files it requests, one at a time.
fn replay(sample : Sample) -> Json raise {
  let next = @linker.new_session(sample.directory)
  let mut reply = next("")
  let seen : Map[String, Bool] = Map([])
  for _ in 0..<(sample.modules.length() + 1) {
    let data = @json.parse(reply)
    let frame : Frame = @json.from_json(data)
    if frame.error is Some(reason) {
      fail(reason)
    }
    match frame.need {
      Some(path) => {
        if seen.contains(path) {
          fail("duplicate request: " + path)
        }
        guard sample.modules.get(path) is Some(text) else {
          fail("unexpected request: " + path)
        }
        seen[path] = true
        reply = next(text)
      }
      None => {
        assert_eq(seen.length(), sample.modules.length())
        assert_eq(next(""), "{\"error\":\"session closed\"}")
        return data
      }
    }
  }
  fail("linker did not finish")
}

///|
fn inspect_graph(
  raw : Json,
  root : String,
  omitted : String,
  deferred : String,
  report : Bool,
) -> Unit raise {
  let g : Output = @json.from_json(raw)
  assert_eq(g.files.length(), 3)
  assert_eq(g.omitted, [omitted])
  assert_true(g.external.is_empty())
  assert_eq(g.routes.length(), 1)
  let route = g.routes[0]
  assert_eq(route.root, root)
  assert_eq(route.visits.length(), g.files.length())
  let files : Map[String, File] = Map([])
  let names : Map[String, Bool] = Map([])
  for f in g.files {
    assert_false(names.contains(f.name))
    assert_true(f.name.has_suffix(".mjs"))
    names[f.name] = true
    files[f.source] = f
  }
  assert_eq(files.length(), 3)
  assert_eq(files[root].name, g.entry)
  assert_eq(files[root].links.length(), 2)
  if deferred != "" {
    assert_eq(files[root].links, ["lib/money.ts", deferred])
    assert_eq(files[deferred].links, ["lib/money.ts"])
    assert_true(
      files[root].code.contains("import(\"./" + files[deferred].name + "\")"),
    )
  } else {
    assert_eq(files[root].links, ["ui/tree.js", "labels.js"])
  }
  for f in g.files {
    for dest in f.links {
      assert_true(f.code.contains("\"./" + files[dest].name + "\""))
    }
  }
  let visited : Map[String, Bool] = Map([])
  for v in route.visits {
    let f = files[v.source]
    assert_false(visited.contains(v.source))
    visited[v.source] = true
    assert_eq(v.parent, if v.source == root { "" } else { root })
    assert_eq(v.depth, if v.source == deferred { 1 } else { 0 })
    assert_eq(f.initial, v.depth == 0)
    if report {
      let kind = if f.initial { "initial" } else { "deferred" }
      println("  \{kind}  \{v.source} -> \{f.name}  depth=\{v.depth}")
    }
  }
  if report {
    println("  unused   " + g.omitted[0])
  }
}

///|
fn verify(report : Bool) -> Json raise {
  let checkout = replay(example())
  let status = replay(card())
  inspect_graph(
    checkout, "app/main.ts", "app/unused.js", "app/receipt.ts", report,
  )
  inspect_graph(status, "Status.jsx", "Draft.jsx", "", report)
  let missing = @linker.new_session(
    (
      #|{"names":["app/main.ts"],"roots":["missing.ts"]}
    ),
  )
  let err : Frame = @json.from_json(@json.parse(missing("")))
  assert_eq(err.error, Some("missing entry: missing.ts"))
  assert_eq(missing(""), "{\"error\":\"session closed\"}")
  if report {
    println("PASS  checkout, JSX aliases, missing entry and closed sessions")
  }
  Json({ "example": checkout, "card": status })
}

///|
/// Accept a small batch of pre-transformed modules. Never run their code.
fn batch(raw : String) -> Json raise {
  let out = @json.parse(@linker.link(raw))
  let frame : Frame = @json.from_json(out)
  if frame.error is Some(reason) {
    fail(reason)
  }
  out
}

///|
fn command(args : Array[String]) -> Unit raise {
  match args {
    [] => ignore(verify(true))
    ["--json"] => println(verify(false).stringify())
    ["--link", raw] => println(batch(raw).stringify())
    _ => fail("usage: verify [--json | --link JSON]")
  }
}

///|
fn main {
  let argv = @env.args()
  let offset = arg_start()
  let args = if argv.length() > offset { argv[offset:].to_owned() } else { [] }
  command(args) catch {
    err => {
      println("FAIL  " + err.to_string())
      @env.exit(1)
    }
  }
}

///|
#cfg(target="js")
fn arg_start() -> Int32 {
  2
}

///|
#cfg(not(target="js"))
fn arg_start() -> Int32 {
  1
}
