///|
#derive(@json.FromJson)
priv struct Directory {
  names : Array[String]
  roots : Array[String]
  bindings : Array[Binding]?
  external : Array[String]?
  packages : Array[String]?
}

///|
/// One closure per build. It owns its queue, so two async transforms can
/// interleave without mixing files. The empty string requests the first path.
#cfg(not(target="native"))
#export_name("newSession")
pub fn new_session(raw : String) -> (String) -> String {
  new_session_impl(raw, None)
}

///|
/// Native hosts use rattlebuild_link. A session closure stays inside MoonBit.
#cfg(target="native")
pub fn new_session(raw : String) -> (String) -> String {
  new_session_impl(raw, None)
}

///|
/// Keep the last successful build’s decoded inputs and serialized artifacts.
/// Resolve every path and dependency again before comparing outputs.
priv struct DecodedInputs {
  mut modules : Map[String, (String, Module)]
  mut artifacts : Map[String, (Artifact, String)]
  mut envelope : (Build, String, String)?
}

///|
/// A separate closure for each editor. Existing sessions keep their own
/// read-only snapshot while a newer build is in flight.
#cfg(target="js")
#export_name("newEditor")
pub fn new_editor() -> (String) -> (String) -> String {
  make_editor()
}

///|
pub fn make_editor() -> (String) -> (String) -> String {
  let memo : DecodedInputs = {
    modules: Map([]),
    artifacts: Map([]),
    envelope: None,
  }
  fn(raw) { new_session_impl(raw, Some(memo)) }
}

///|
fn new_session_impl(raw : String, memo : DecodedInputs?) -> (String) -> String {
  let previous = memo.map(fn(c) { c.modules })
  let next : Map[String, (String, Module)] = Map([])
  let mut current : Plan? = None
  let mut done = false
  fn step(incoming : String) -> String {
    if done {
      return "{\"error\":\"session closed\"}"
    }
    try {
      let plan = match current {
        None => {
          if incoming != "" {
            raise Bad("expected start")
          }
          let d : Directory = @json.from_json(
            @json.parse(raw, reject_duplicate_keys=true),
          )
          let p = start(d.roots, d.names)
          if d.bindings is Some(bindings) {
            bind_imports(p, bindings)
          }
          if d.external is Some(external) {
            bind_host(p, external)
          }
          if d.packages is Some(packages) {
            bind_packages(p, packages)
          }
          current = Some(p)
          p
        }
        Some(p) => {
          let key = p.queue[p.cursor]
          // Compare the exact serialized packet, including import offsets.
          // Re-run accept even on hits to recheck all edges and host bindings.
          let cached = previous.bind(fn(modules) { modules.get(key) })
          let m : Module = match cached {
            Some((saved, decoded)) if saved == incoming => decoded
            _ =>
              @json.from_json(@json.parse(incoming, reject_duplicate_keys=true))
          }
          accept(p, m)
          if memo is Some(_) {
            next[key] = (incoming, m)
          }
          p
        }
      }
      if plan.cursor < plan.queue.length() {
        Json({ "need": plan.queue[plan.cursor] }).stringify()
      } else {
        done = true
        current = None
        let build = finish(plan)
        match memo {
          Some(c) => {
            let output = encode_build(build, c)
            c.modules = next
            output
          }
          None => Json(build).stringify()
        }
      }
    } catch {
      Bad(reason) => {
        done = true
        current = None
        Json({ "error": reason }).stringify()
      }
      _ => {
        done = true
        current = None
        "{\"error\":\"invalid build session input\"}"
      }
    }
  }
  step
}

///|
/// Encode the two sides of the files array in the standard field order.
/// Split at the field itself, never by searching inside serialized text.
fn encode_envelope(header : Build) -> (String, String)? {
  guard Json(header) is Object(fields) else { return None }
  let mut out = StringBuilder()
  let mut prefix : String? = None
  out.write_string("{")
  let mut first = true
  for key, value in fields {
    if !first {
      out.write_string(",")
    }
    first = false
    out.write_string(Json(key).stringify())
    out.write_string(":")
    if key == "files" {
      out.write_string("[")
      prefix = Some(out.to_string())
      out = StringBuilder()
      out.write_string("]")
    } else {
      out.write_string(value.stringify())
    }
  }
  out.write_string("}")
  guard prefix is Some(start) else { return None }
  Some((start, out.to_string()))
}

///|
/// Reuse serialized metadata only after resolving the whole graph. Compare
/// every route (including parent and depth), external, entry and omission.
/// The metadata snapshot contains no files. Artifacts are checked separately.
fn encode_build(build : Build, state : DecodedInputs) -> String {
  let header : Build = { ..build, files: [], }
  let (prefix, suffix) = match state.envelope {
    Some((old, left, right)) if old == header => (left, right)
    _ => {
      guard encode_envelope(header) is Some(parts) else {
        return Json(build).stringify()
      }
      parts
    }
  }
  let saved : Map[String, (Artifact, String)] = Map([])
  let out = StringBuilder()
  out.write_string(prefix)
  for i, item in build.files {
    if i > 0 {
      out.write_string(",")
    }
    let encoded = match state.artifacts.get(item.source) {
      Some((old, body)) if old == item => body
      _ => Json(item).stringify()
    }
    saved[item.source] = (item, encoded)
    out.write_string(encoded)
  }
  out.write_string(suffix)
  let result = out.to_string()
  state.artifacts = saved
  state.envelope = Some((header, prefix, suffix))
  result
}
