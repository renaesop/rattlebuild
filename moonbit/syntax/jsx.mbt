///|
fn Parser::jsx_name(p : Parser) -> String raise Problem {
  let mut text = p.name()
  while p.c() == 45 {
    p.i += 1
    if !letter(p.c()) {
      raise p.err("expected JSX name segment")
    }
    text = text + "-" + p.name()
  }
  text
}

///|
fn Parser::embedded(p : Parser) -> String raise Problem {
  p.expect("{")
  let code = p.expr(0)
  p.expect("}")
  code
}

///|
/// Use the classic h(tag, props, ...children) calling convention. Tag text
/// has its own scanning mode. Never treat it as JavaScript or as an import.
fn Parser::element(p : Parser) -> String raise Problem {
  p.enter()
  let tag = p.jsx_name()
  let first = tag[0].to_int()
  let component = first >= 65 && first <= 90
  if component && tag.contains("-") {
    raise p.err("invalid component")
  }
  let ctor = if component { tag } else { Json(tag).stringify() }
  let props = []
  let keys : Map[String, Bool] = Map([])
  let mut closed = false
  while true {
    if p.eat(">") {
      break
    }
    if p.eat("/") {
      p.expect(">")
      closed = true
      break
    }
    let key = p.jsx_name()
    if keys.contains(key) || key == "__proto__" {
      raise p.err("duplicate or unsupported JSX property")
    }
    keys[key] = true
    let value = if p.eat("=") {
      p.skip()
      if p.c() == 34 || p.c() == 39 {
        let s = p.take()
        if s.contains("&") || s.contains("\\") {
          raise p.err("use a string expression here")
        }
        s
      } else {
        p.embedded()
      }
    } else {
      "true"
    }
    props.push(Json(key).stringify() + ": " + value)
  }
  let arg = if props.is_empty() { "null" } else { "{" + props.join(", ") + "}" }
  let args = [ctor, arg]
  if !closed {
    while true {
      match p.c() {
        -1 => raise p.err("unclosed JSX " + tag)
        123 => args.push(p.embedded())
        60 => {
          p.i += 1
          if p.c() == 47 {
            p.i += 1
            if p.jsx_name() != tag {
              raise p.err("expected </" + tag + ">")
            }
            p.expect(">")
            break
          }
          args.push(p.element())
        }
        _ => {
          let start = p.i
          while p.c() >= 0 && p.c() != 60 && p.c() != 123 {
            if p.c() == 38 || p.c() == 125 || p.c() == 62 {
              raise p.err("use a JSX expression for special text")
            }
            p.i += 1
          }
          let raw = p.src[start:p.i].to_owned()
          let lines = raw
            .replace_all(old="\r\n", new="\n")
            .replace_all(old="\r", new="\n")
            .split("\n")
            .collect()
          let words = []
          for i, row in lines {
            let part = row.to_owned().replace_all(old="\t", new=" ")
            let l = if i == 0 { part } else { part.trim_start().to_owned() }
            let piece = if i + 1 == lines.length() {
              l
            } else {
              l.trim_end().to_owned()
            }
            if piece != "" {
              words.push(piece)
            }
          }
          if !words.is_empty() {
            args.push(Json(words.join(" ")).stringify())
          }
        }
      }
    }
  }
  p.depth -= 1
  "h(" + args.join(", ") + ")"
}
