///|
/// Input is source text, never precompiled code or precomputed import ranges.
#derive(@json.FromJson)
priv struct Project {
  entry : String
  files : Map[String, String]
}

///|
#derive(ToJson)
priv struct Edge {
  spec : String
  lo : Int32
  hi : Int32
  deferred : Bool
  sideEffect : Bool
}

///|
#derive(ToJson)
priv struct Packet {
  path : String
  code : String
  refs : Array[Edge]
}

///|
#derive(@json.FromJson)
priv struct Request {
  need : String?
}

///|
fn parser(path : String, src : String) -> Parser raise Problem {
  let ts = path.has_suffix(".ts") || path.has_suffix(".tsx")
  let jsx = path.has_suffix(".jsx") || path.has_suffix(".tsx")
  if !ts && !jsx && !path.has_suffix(".js") && !path.has_suffix(".mjs") {
    raise Invalid("unsupported input: " + path)
  }
  if src.length() > 131072 {
    raise Invalid("module size limit: " + path)
  }
  let mut suffix = 0
  while src.contains("__rb\{suffix}") {
    suffix += 1
  }
  { path, src, i: 0, depth: 0, temp: "__rb\{suffix}", ts, jsx, }
}

///|
fn Parser::read_import(
  p : Parser,
  offset : Int32,
  refs : Array[Edge],
) -> String raise Problem {
  let erased = p.ts && p.eat("type")
  let members = []
  let named = p.eat("{")
  if named {
    while !p.eat("}") {
      let id = p.ident()
      members.push(if p.eat("as") { id + " as " + p.ident() } else { id })
      if !p.eat(",") {
        p.expect("}")
        break
      }
    }
    p.expect("from")
  }
  let literal = p.take()
  if !(literal.has_prefix("\"") || literal.has_prefix("'")) ||
    literal.contains("\\") {
    raise p.err("expected literal local import")
  }
  p.expect(";")
  if erased {
    if !named {
      raise p.err("expected type bindings")
    }
    return ""
  }
  let spec = literal[1:literal.length() - 1].to_owned()
  if !(spec.has_prefix("./") || spec.has_prefix("../")) || spec.contains("?") {
    raise p.err("relative module paths only")
  }
  let lead = if named {
    "import { " + members.join(", ") + " } from "
  } else {
    "import "
  }
  let lo = offset + lead.length() + 1
  refs.push({
    spec,
    lo,
    hi: lo + spec.length(),
    deferred: false,
    sideEffect: !named,
  })
  lead + literal + ";\n"
}

///|
fn Parser::statement(
  p : Parser,
  offset : Int32,
  refs : Array[Edge],
) -> String raise Problem {
  if p.eat("import") {
    return p.read_import(offset, refs)
  }
  let expose = p.eat("export")
  let prefix = if expose { "export " } else { "" }
  if p.ts && p.eat("type") {
    ignore(p.ident())
    p.expect("=")
    p.type_expr()
    p.expect(";")
    return ""
  }
  if p.ts && p.eat("interface") {
    ignore(p.ident())
    if p.peek() != "{" {
      raise p.err("expected interface body")
    }
    p.type_expr()
    ignore(p.eat(";"))
    return ""
  }
  if expose && p.eat("default") {
    let code = p.expr(0)
    p.expect(";")
    return "export default " + code + ";\n"
  }
  if p.eat("const") {
    let id = p.ident()
    p.annotation()
    p.expect("=")
    let code = p.expr(0)
    p.expect(";")
    return prefix + "const " + id + " = " + code + ";\n"
  }
  if p.eat("function") {
    let id = p.ident()
    let args = p.params()
    p.expect("{")
    p.expect("return")
    let start = p.i
    p.skip()
    for j in start..<p.i {
      if line(p.src[j].to_int()) {
        raise p.err("newline after return")
      }
    }
    let code = p.expr(0)
    ignore(p.eat(";"))
    p.expect("}")
    return prefix + "function " + id + args + " { return " + code + "; }\n"
  }
  raise p.err("expected import, type, const, function or export")
}

///|
fn transform(path : String, src : String) -> Packet raise Problem {
  let p = parser(path, src)
  let out = StringBuilder()
  let refs : Array[Edge] = []
  let mut offset = 0
  p.skip()
  while p.c() >= 0 {
    let emitted = p.statement(offset, refs)
    out.write_string(emitted)
    offset += emitted.length()
    p.skip()
  }
  { path, refs, code: out.to_string(), }
}

///|
/// MoonBit selects, parses, lowers and links every reachable source.
fn build(project : Project) -> String raise {
  let names = project.files.keys().collect()
  let advance = @linker.new_session(
    Json({ "roots": [project.entry], "names": names }).stringify(),
  )
  let mut state = advance("")
  for _ in 0..<(names.length() + 1) {
    let frame : Request = @json.from_json(@json.parse(state))
    guard frame.need is Some(path) else { return state }
    guard project.files.get(path) is Some(src) else {
      raise Invalid("missing input: " + path)
    }
    state = advance(Json(transform(path, src)).stringify())
  }
  raise Invalid("unexpected linker request")
}

///|
#cfg(target="js")
#export_name("compileProject")
pub fn compile_project(input : String) -> String {
  compile(input)
}

///|
pub fn compile(input : String) -> String {
  try {
    let project : Project = @json.from_json(
      @json.parse(input, reject_duplicate_keys=true),
    )
    build(project)
  } catch {
    Invalid(reason) => Json({ "error": reason }).stringify()
    _ => "{\"error\":\"invalid source project\"}"
  }
}
