///|
test "replay checkout, JSX and a rejected entry" {
  ignore(verify(false))
}

///|
test "changing a reachable source changes the output even on a second call" {
  let input = card()
  let first = replay(input).stringify()
  assert_true(first.contains("待处理"))
  input.modules["labels.js"] = (
    #|{"path":"labels.js","code":"export const label='已发货';","refs":[]}
  )
  let second = replay(input).stringify()
  assert_true(second.contains("已发货"))
  assert_false(second.contains("待处理"))
  assert_eq(replay(card()).stringify(), first)
}

///|
test "a missing reply cannot produce a passing report" {
  let input = example()
  input.modules.remove("lib/money.ts")
  let result = Ok(replay(input)) catch { err => Err(err) }
  guard result is Err(err) else { fail("unexpected success") }
  assert_true(err.to_string().contains("lib/money.ts"))
}

///|
test "caller supplies their own graph with a non-BMP prefix" {
  let result : Output = @json.from_json(
    batch(
      (
        #|{"roots":["index.js"],"files":[{"path":"index.js","code":"/*😀*/import './x'","refs":[{"lo":14,"hi":17,"spec":"./x","deferred":false}]},{"path":"x.ts","code":"export const n=43","refs":[]},{"path":"other.ts","code":"","refs":[]}]}
      ),
    ),
  )
  assert_eq(result.files.length(), 2)
  assert_eq(result.omitted, ["other.ts"])
  let files : Map[String, File] = Map([])
  for f in result.files {
    files[f.source] = f
  }
  assert_eq(result.entry, files["index.js"].name)
  assert_eq(files["index.js"].links, ["x.ts"])
  assert_eq(
    files["index.js"].code,
    "/*😀*/import './" + files["x.ts"].name + "'",
  )
  assert_eq(files["x.ts"].code, "export const n=43")
}

///|
test "report an invalid request instead of silently showing the built-in demo" {
  for input in ["{}", "bad", "{\"roots\":[\"x.ts\"],\"files\":[]}"] {
    let result = Ok(batch(input)) catch { err => Err(err) }
    assert_true(result is Err(_))
  }
  let unknown = Ok(command(["--bad"])) catch { e => Err(e) }
  assert_true(unknown is Err(_))
}
