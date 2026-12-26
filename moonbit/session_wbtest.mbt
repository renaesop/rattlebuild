///|
test "no request for an unused module, fail closed on reuse" {
  let next = new_session(
    (
      #|{"names":["idle.jsx","a.ts"],"roots":["a.ts"]}
    ),
  )
  assert_eq(next(""), "{\"need\":\"a.ts\"}")
  let last_reply = next(
    (
      #|{"path":"a.ts","code":"42","refs":[]}
    ),
  )
  assert_true(last_reply.contains("\"omitted\":[\"idle.jsx\"]"))
  assert_true(next("").contains("session closed"))
}

///|
test "reject an out-of-order response" {
  let next = new_session(
    (
      #|{"names":["a.js","b.js"],"roots":["a.js"]}
    ),
  )
  ignore(next(""))
  assert_true(
    next(
      (
        #|{"path":"b.js","code":"42","refs":[]}
      ),
    ).contains("unexpected module"),
  )
  assert_true(next("").contains("session closed"))
}

///|
test "do not reinterpret directory endings as file paths" {
  for path in ["./dir/.", "./dir/..", "./dir/"] {
    let plan = start(["a.js"], ["a.js", "dir.js"])
    let reason = try {
      accept(plan, fixture("a.js", path, false))
      ""
    } catch {
      Bad(message) => message
    }
    assert_true(reason.has_prefix("directory import"))
  }
}

///|
test "two builds can progress independently" {
  let left = new_session(
    (
      #|{"names":["a.js"],"roots":["a.js"]}
    ),
  )
  let right = new_session(
    (
      #|{"names":["b.js"],"roots":["b.js"]}
    ),
  )
  assert_true(left("").contains("a.js"))
  assert_true(right("").contains("b.js"))
  assert_true(
    right(
      (
        #|{"path":"b.js","code":"right","refs":[]}
      ),
    ).contains("right"),
  )
  assert_true(
    left(
      (
        #|{"path":"a.js","code":"left","refs":[]}
      ),
    ).contains("left"),
  )
}

///|
test "duplicates, absent entry and broken JSON" {
  assert_true(
    new_session(
      (
        #|{"names":["a.js","a.js"],"roots":["a.js"]}
      ),
    )("").contains("duplicate source"),
  )
  assert_true(
    new_session(
      (
        #|{"names":[],"roots":["a.js"]}
      ),
    )("").contains("missing entry"),
  )
  assert_true(new_session("{")("").contains("invalid"))
}
