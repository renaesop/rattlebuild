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
#export_name("newSession")
pub fn new_session(raw : String) -> (String) -> String {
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
          let m : Module = @json.from_json(
            @json.parse(incoming, reject_duplicate_keys=true),
          )
          accept(p, m)
          p
        }
      }
      if plan.cursor < plan.queue.length() {
        Json({ "need": plan.queue[plan.cursor] }).stringify()
      } else {
        done = true
        current = None
        Json(finish(plan)).stringify()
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
