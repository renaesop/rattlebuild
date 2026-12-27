///|
test "unchanged packet still resolves against a changed directory" {
  let editor = make_editor()
  let app =
    #|{"path":"a.js","code":"./b","refs":[{"lo":0,"hi":3,"spec":"./b","deferred":false}]}
  let base =
    #|{"names":["a.js","b.ts"],"roots":["a.js"]}
  let first = editor(base)
  ignore(first(""))
  assert_eq(first(app), "{\"need\":\"b.ts\"}")
  let b =
    #|{"path":"b.ts","code":"TS","refs":[]}
  assert_true(first(b).contains("TS"))
  let changed = editor(
    (
      #|{"names":["a.js","b.js","b.ts"],"roots":["a.js"]}
    ),
  )
  ignore(changed(""))
  assert_true(changed(app).contains("ambiguous"))
  let after = editor(base)
  ignore(after(""))
  assert_eq(after(app), "{\"need\":\"b.ts\"}")
  assert_true(after(b).contains("TS"))
}

///|
test "host choices do not erase cached references" {
  let editor = make_editor()
  let app =
    #|{"path":"a.js","code":"ui","refs":[{"lo":0,"hi":2,"spec":"ui","deferred":false}]}
  let host =
    #|{"names":["a.js"],"roots":["a.js"],"external":["ui"]}
  let mapped =
    #|{"names":["a.js","b.js"],"roots":["a.js"],"bindings":[{"name":"ui","file":"b.js"}]}
  let first = editor(host)
  ignore(first(""))
  let expected = first(app)
  assert_true(expected.contains("\"external\":[\"ui\"]"))
  let second = editor(mapped)
  ignore(second(""))
  assert_eq(second(app), "{\"need\":\"b.js\"}")
  let leaf =
    #|{"path":"b.js","code":"B","refs":[]}
  assert_true(second(leaf).contains("./m1.mjs"))
  let third = editor(host)
  ignore(third(""))
  assert_eq(third(app), expected)
}

///|
test "failed parse and stale interleaved sessions keep exact input boundaries" {
  let editor = make_editor()
  let head =
    #|{"names":["a.js"],"roots":["a.js"]}
  let packet =
    #|{"path":"a.js","code":"one","refs":[]}
  let newer =
    #|{"path":"a.js","code":"two","refs":[]}
  let prime = editor(head)
  ignore(prime(""))
  let expected = prime(packet)
  let left = editor(head)
  let right = editor(head)
  ignore(left(""))
  ignore(right(""))
  assert_true(right(newer).contains("two"))
  assert_eq(left(packet), expected)
  assert_true(left(packet).contains("closed"))
  let bad = editor(head)
  ignore(bad(""))
  assert_true(bad(packet + "!").contains("invalid build session input"))
  let next = editor(head)
  ignore(next(""))
  assert_true(next(newer).contains("two"))
}

///|
test "only the last successful reachable set is retained" {
  let state : DecodedInputs = {
    modules: Map([]),
    artifacts: Map([]),
    envelope: None,
  }
  let a =
    #|{"path":"a.js","code":"A","refs":[]}
  let b =
    #|{"path":"b.js","code":"B","refs":[]}
  let start =
    #|{"names":["a.js","b.js"],"roots":["a.js","b.js"]}
  let end =
    #|{"names":["a.js","b.js"],"roots":["b.js"]}
  let seed = new_session_impl(start, Some(state))
  ignore(seed(""))
  ignore(seed(a))
  ignore(seed(b))
  assert_eq(state.modules.length(), 2)
  assert_eq(state.artifacts.length(), 2)
  let bad = new_session_impl(end, Some(state))
  ignore(bad(""))
  assert_true(bad(a).contains("unexpected module"))
  assert_eq(state.modules.length(), 2)
  assert_eq(state.artifacts.length(), 2)
  let ok = new_session_impl(end, Some(state))
  ignore(ok(""))
  ignore(ok(b))
  assert_eq(state.modules.length(), 1)
  assert_eq(state.artifacts.length(), 1)
  assert_true(state.modules.contains("b.js"))
}

///|
test "a repeated output follows graph numbering, roots and lazy edges" {
  let edit = make_editor()
  let first =
    #|{"names":["b.js","c.js"],"roots":["b.js"]}
  let expanded =
    #|{"names":["a.js","b.js","c.js"],"roots":["a.js","b.js"]}
  let shared =
    #|{"names":["b.js","c.js"],"roots":["b.js","c.js"]}
  let a =
    #|{"path":"a.js","code":"A","refs":[]}
  let b =
    #|{"path":"b.js","code":"./c","refs":[{"lo":0,"hi":3,"spec":"./c","deferred":true}]}
  let c =
    #|{"path":"c.js","code":"export let s='雪🌈';","refs":[]}
  for
    (head, frames) in [
      (first, [b, c]),
      (expanded, [a, b, c]),
      (shared, [b, c]),
      (first, [b, c]),
    ] {
    let reference = new_session(head)
    let cached = edit(head)
    assert_eq(cached(""), reference(""))
    for frame in frames {
      assert_eq(cached(frame), reference(frame))
    }
  }
}

///|
test "the editor preserves escaping in styles and raw text" {
  let edit = make_editor()
  let head =
    #|{"names":["a.js","b.css"],"roots":["a.js"]}
  let a =
    #|{"path":"a.js","code":"./b.css ./b.css?raw","refs":[{"lo":0,"hi":7,"spec":"./b.css","deferred":false,"sideEffect":true},{"lo":8,"hi":19,"spec":"./b.css?raw","deferred":false}]}
  for text in ["雪", "雪", "quote \" slash \\ newline \n", "雪"] {
    let reference = new_session(head)
    let cached = edit(head)
    let packet =
      #|{"path":"b.css","code":
    let raw =
      #|{"path":"b.css?raw","code":
    let end =
      #|,"refs":[]}
    let body = Json(text).stringify() + end
    for frame in ["", a, packet + body, raw + body] {
      let got = cached(frame)
      assert_eq(got, reference(frame))
      assert_true(!got.contains("\"error\":"))
    }
  }
}

///|
test "route depth changes with the same files and all artifacts initially loaded" {
  let edit = make_editor()
  let head =
    #|{"names":["a.js","b.js"],"roots":["a.js","b.js"]}
  let swapped =
    #|{"names":["a.js","b.js"],"roots":["b.js","a.js"]}
  let eager =
    #|{"path":"a.js","code":"./b","refs":[{"lo":0,"hi":3,"spec":"./b","deferred":false}]}
  let deferred_frame =
    #|{"path":"a.js","code":"./b","refs":[{"lo":0,"hi":3,"spec":"./b","deferred":true}]}
  let b =
    #|{"path":"b.js","code":"B","refs":[]}
  let update =
    #|{"path":"b.js","code":"new","refs":[]}
  for
    (request, frames) in [
      (head, [eager, b]),
      (head, [eager, update]),
      (head, [deferred_frame, update]),
      (swapped, [b, deferred_frame]),
      (head, [eager, b]),
    ] {
    let reference = new_session(request)
    let cached = edit(request)
    assert_eq(cached(""), reference(""))
    assert_eq(cached(frames[0]), reference(frames[0]))
    let result = cached(frames[1])
    assert_eq(result, reference(frames[1]))
    assert_true(result.contains("\"routes\""))
    assert_false(result.contains("\"initial\":false"))
    assert_eq(result.contains("\"depth\":1"), frames.contains(deferred_frame))
  }
}

///|
test "per-editor metadata omits source code and respects unused file names" {
  let state : DecodedInputs = {
    modules: Map([]),
    artifacts: Map([]),
    envelope: None,
  }
  let data =
    #|{"path":"main.js","code":"// \"files\":[]\nconst secret = '📝';","refs":[]}
  let first =
    #|{"names":["main.js","unused.ts"],"roots":["main.js"]}
  let second =
    #|{"names":["main.js","other.ts"],"roots":["main.js"]}
  for request in [first, first, second, first] {
    let cached = new_session_impl(request, Some(state))
    let reference = new_session(request)
    assert_eq(cached(""), reference(""))
    let serialized = cached(data)
    assert_eq(serialized, reference(data))
    assert_true(serialized.contains("secret"))
    guard state.envelope is Some((meta, left, right)) else {
      fail("missing metadata")
    }
    assert_true(meta.files.is_empty())
    assert_false((left + right).contains("secret"))
    assert_eq((left + right).contains("other.ts"), request == second)
  }
}
