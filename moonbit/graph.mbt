///|
#derive(@json.FromJson)
priv struct Ref {
  lo : Int32
  hi : Int32
  spec : String
  deferred : Bool
  sideEffect : Bool?
}

///|
#derive(@json.FromJson)
priv struct Module {
  path : String
  code : String
  refs : Array[Ref]
}

///|
#derive(@json.FromJson)
priv struct Input {
  roots : Array[String]
  files : Array[Module]
}

///|
#derive(ToJson, Eq)
priv struct Artifact {
  source : String
  name : String
  code : String
  initial : Bool
  links : Array[String]
}

///|
#derive(ToJson, Eq)
priv struct Build {
  entry : String
  entries : Array[String]
  files : Array[Artifact]
  omitted : Array[String]
  routes : Array[EntryRoute]
  external : Array[String]
}

///|
priv suberror LinkError {
  Bad(String)
}

///|
fn valid_name(s : String) -> Bool {
  if s.is_empty() || s == "." || s == ".." {
    return false
  }
  for i in 0..<s.length() {
    let n = s[i].to_int()
    if !((n >= 97 && n <= 122) ||
      (n >= 65 && n <= 90) ||
      (n >= 48 && n <= 57) ||
      n == 46 ||
      n == 95 ||
      n == 45) {
      return false
    }
  }
  true
}

///|
/// A question mark is not a legal input filename character. Use a separate
/// graph key for the exact text, even if the same file also runs as ESM.
fn raw_path(s : String) -> String {
  s[:s.length() - 4].to_owned()
}

///|
fn resolve_path(
  from : String,
  spec : String,
  all : Map[String, Module],
  raw~ : Bool = false,
) -> String raise LinkError {
  if spec.has_suffix("/.") || spec.has_suffix("/..") || spec.has_suffix("/") {
    raise Bad("directory import: " + spec)
  }
  if !(spec.has_prefix("./") || spec.has_prefix("../")) {
    raise Bad("\{from}: relative imports required: \{spec}")
  }
  let stack = from.split("/").map(s => s.to_owned()).collect()
  ignore(stack.pop())
  for seg in spec.split("/") {
    let part = seg.to_owned()
    if part == ".." {
      if stack.pop() is None {
        raise Bad("\{from}: outside project: \{spec}")
      }
    } else if part != "." {
      if !valid_name(part) {
        raise Bad("\{from}: unsupported path: \{spec}")
      }
      stack.push(part)
    }
  }
  let key = stack.join("/")
  if all.contains(key) {
    return key
  }
  let extensions = [".js", ".mjs", ".ts", ".jsx", ".tsx"]
  // Resolve by tier. Do not keep a successful answer across a file tree edit.
  if unique_target(all, key, extensions, from, spec) is Some(file) {
    return file
  }
  // A raw request names the original input, not another file's emitted JS.
  if !raw {
    if key.has_suffix(".js") && !key.has_suffix(".d.js") {
      let stem = key[:key.length() - 3].to_owned()
      if !stem.has_suffix("/") && !stem.is_empty() {
        if unique_target(all, stem, [".ts", ".tsx"], from, spec) is Some(ts) {
          return ts
        }
      }
    } else if !stack[stack.length() - 1].contains(".") {
      if unique_target(all, key + "/index", extensions, from, spec)
        is Some(index) {
        return index
      }
    }
  }
  raise Bad("\{from}: cannot resolve \{spec}")
}

///|
/// Ambiguity is an error even when another tier could resolve the request.
/// Include the conflicting names so a user can import the intended file.
fn unique_target(
  all : Map[String, Module],
  stem : String,
  extensions : Array[String],
  from : String,
  spec : String,
) -> String? raise LinkError {
  let mut result = None
  for ext in extensions {
    let name = stem + ext
    if all.contains(name) {
      if result is Some(prev) {
        raise Bad("\{from}: ambiguous \{spec}: \{prev} or \{name}")
      }
      result = Some(name)
    }
  }
  result
}

///|
priv struct Plan {
  roots : Array[String]
  all : Map[String, Module]
  bindings : Map[String, String]
  host : Map[String, Bool]
  packages : Map[String, Bool]
  seen : Map[String, Bool]
  queue : Array[String]
  graph : Map[String, Array[String]]
  mut cursor : Int32
}

///|
fn start(roots : Array[String], names : Array[String]) -> Plan raise LinkError {
  let all : Map[String, Module] = Map([])
  for name in names {
    for part in name.split("/") {
      if !valid_name(part.to_owned()) {
        raise Bad("invalid source path: " + name)
      }
    }
    if all.contains(name) {
      raise Bad("duplicate source: " + name)
    }
    all[name] = { path: name, code: "", refs: [], }
  }
  if roots.is_empty() {
    raise Bad("entry required")
  }
  let queue : Array[String] = []
  let seen : Map[String, Bool] = Map([])
  for key in roots {
    if key.has_suffix(".css") {
      raise Bad("expected script entry: " + key)
    }
    if !all.contains(key) {
      raise Bad("missing entry: " + key)
    }
    if seen.contains(key) {
      raise Bad("duplicate entry: " + key)
    }
    queue.push(key)
    seen[key] = true
  }
  {
    roots,
    all,
    seen,
    queue,
    graph: Map([]),
    bindings: Map([]),
    host: Map([]),
    packages: Map([]),
    cursor: 0,
  }
}

///|
/// Only a scheduled file may introduce new edges. Source spans are UTF-16
/// offsets in transformed code. A module enters the queue exactly once.
fn accept(plan : Plan, m : Module) -> Unit raise LinkError {
  let key = m.path
  if plan.cursor >= plan.queue.length() || key != plan.queue[plan.cursor] {
    raise Bad("unexpected module: " + key)
  }
  if key.has_suffix("?raw") {
    if !m.refs.is_empty() {
      raise Bad("unexpected imports in raw text: " + key)
    }
    plan.all[key] = {
      ..m,
      code: "export default " + Json(m.code).stringify() + ";",
    }
    plan.graph[key] = []
    plan.cursor += 1
    return
  }
  if key.has_suffix(".css") {
    if !m.refs.is_empty() {
      raise Bad("unexpected JS references in stylesheet: " + key)
    }
    plan.all[key] = { ..m, code: stylesheet_module(key, m.code), }
    plan.graph[key] = []
    plan.cursor += 1
    return
  }
  let deps : Array[String] = []
  let local_refs : Array[Ref] = []
  let mut last = 0
  for edge in m.refs {
    if edge.lo < last ||
      edge.hi <= edge.lo ||
      edge.hi > m.code.length() ||
      m.code[edge.lo:edge.hi].to_owned() != edge.spec {
      raise Bad("invalid source span: " + key)
    }
    last = edge.hi
    // Host imports stay in the source. Keep refs and targets aligned for
    // every later local rewrite and for the reachability walk.
    if plan.host.contains(edge.spec) ||
      (!plan.bindings.contains(edge.spec) && host_package(plan, edge.spec)) {
      plan.host[edge.spec] = true
      continue
    }
    let target = match plan.bindings.get(edge.spec) {
      Some(path) => path
      None =>
        if edge.spec.has_suffix("?raw") {
          let path = raw_path(edge.spec)
          if path.contains("?") {
            raise Bad("unsupported query: " + edge.spec)
          }
          resolve_path(key, path, plan.all, raw=true) + "?raw"
        } else {
          resolve_path(key, edge.spec, plan.all)
        }
    }
    if target.has_suffix(".css") {
      check_stylesheet(key, target, edge)
    }
    local_refs.push(edge)
    deps.push(target)
    if !plan.seen.contains(target) {
      plan.seen[target] = true
      plan.queue.push(target)
    }
  }
  plan.all[key] = { ..m, refs: local_refs, }
  plan.graph[key] = deps
  plan.cursor += 1
}

///|
/// Run the same state machine with a pre-transformed set of input modules.
fn assemble(input : Input) -> Build raise LinkError {
  let plan = start(input.roots, input.files.map(m => m.path))
  let by_name : Map[String, Module] = Map([])
  for m in input.files {
    by_name[m.path] = m
  }
  while plan.cursor < plan.queue.length() {
    let key = plan.queue[plan.cursor]
    if key.has_suffix("?raw") {
      accept(plan, { path: key, code: by_name[raw_path(key)].code, refs: [], })
    } else {
      accept(plan, by_name[key])
    }
  }
  finish(plan)
}

///|
fn finish(plan : Plan) -> Build raise LinkError {
  if plan.cursor != plan.queue.length() {
    raise Bad("missing scheduled module")
  }
  let queue = plan.queue
  let all = plan.all
  let seen = plan.seen
  let graph = plan.graph
  // Aggregate flags stay compatible, while routes preserve each entry's view.
  let routes = plan.roots.map(root => entry_route(plan, root))
  let initial : Map[String, Bool] = Map([])
  for route in routes {
    for v in route.visits {
      if v.depth == 0 {
        initial[v.source] = true
      }
    }
  }
  let names : Map[String, String] = Map([])
  queue.sort()
  for j, k in queue {
    names[k] = "m\{j}.mjs"
  }
  let files : Array[Artifact] = []
  for key in queue {
    let m = all[key]
    let out = StringBuilder()
    let mut pos = 0
    for j, e in m.refs {
      out.write_string(m.code[pos:e.lo].to_owned())
      out.write_string("./" + names[graph[key][j]])
      pos = e.hi
    }
    out.write_string(m.code[pos:].to_owned())
    files.push({
      source: key,
      name: names[key],
      code: out.to_string(),
      initial: initial.contains(key),
      links: graph[key],
    })
  }
  let omitted = all
    .keys()
    .filter(k => !seen.contains(k) && !seen.contains(k + "?raw"))
    .collect()
  omitted.sort()
  let external = plan.host.keys().filter(k => plan.host[k]).collect()
  external.sort()
  {
    entry: names[plan.roots[0]],
    entries: plan.roots.map(k => names[k]),
    files,
    omitted,
    external,
    routes,
  }
}

///|
#cfg(not(target="native"))
#export_name("link")
pub fn link(raw : String) -> String {
  link_impl(raw)
}

///|
/// Native hosts use rattlebuild_link. A session closure stays inside MoonBit.
#cfg(target="native")
#export_name("rattlebuild_link")
pub fn link(raw : String) -> String {
  link_impl(raw)
}

///|
fn link_impl(raw : String) -> String {
  try {
    let input : Input = @json.from_json(
      @json.parse(raw, reject_duplicate_keys=true),
    )
    Json(assemble(input)).stringify()
  } catch {
    Bad(reason) => Json({ "error": reason }).stringify()
    _ => "{\"error\":\"invalid module data\"}"
  }
}
