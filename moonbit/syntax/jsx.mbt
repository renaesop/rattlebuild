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
/// Decode one reference after '&'. Do not decode a replacement a second time.
/// Keep raw ampersands, for example in A&B and URLs with a query string.
fn Parser::jsx_decode(
  p : Parser,
  raw : String,
  start : Int32,
) -> String raise Problem {
  if !raw.contains("&") {
    return raw
  }
  let out = StringBuilder()
  let mut i = 0
  let mut copied = 0
  while i < raw.length() {
    if raw[i].to_int() != 38 {
      i += 1
      continue
    }
    let mark = i
    i += 1
    let numeric = i < raw.length() && raw[i].to_int() == 35
    if numeric {
      i += 1
    }
    while i < raw.length() {
      let c = raw[i].to_int()
      if !(digit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        break
      }
      i += 1
    }
    if i == raw.length() || raw[i].to_int() != 59 || i == mark + 1 {
      continue
    }
    let value = if numeric {
      jsx_number(raw[mark + 2:i])
    } else {
      match raw[mark + 1:i] {
        "lt" => Some('<')
        "gt" => Some('>')
        "amp" => Some('&')
        "quot" => Some('"')
        "apos" => Some('\'')
        "nbsp" => Some('\u{00a0}')
        _ => None
      }
    }
    match value {
      None => {
        p.i = start + mark
        raise p.err("unsupported JSX character reference")
      }
      Some(ch) => {
        out.write_stringview(raw[copied:mark])
        out.write_char(ch)
        i += 1
        copied = i
      }
    }
  }
  out.write_stringview(raw[copied:])
  out.to_string()
}

///|
/// Bound the accumulator before reading another digit. The limit is a
/// Unicode scalar, not a UTF-16 code unit; lone surrogates are rejected.
fn jsx_number(digits : StringView) -> Char? {
  let hex = digits.has_prefix("x")
  let radix = if hex { 16 } else { 10 }
  let start = if hex { 1 } else { 0 }
  if digits.length() == start {
    return None
  }
  let mut value = 0
  for i in start..<digits.length() {
    let c = digits[i].to_int()
    let d = match c {
      48..<=57 => c - 48
      65..<=70 => c - 55
      97..<=102 => c - 87
      _ => return None
    }
    if d >= radix {
      return None
    }
    value = value * radix + d
    if value > 0x10FFFF {
      return None
    }
  }
  if value >= 0xD800 && value <= 0xDFFF {
    return None
  }
  value.to_char()
}

///|
/// Spaces between an expression and the text on the same line matter. Trim
/// indentation at source line boundaries only. A numeric reference for a
/// space, tab or line feed is data and must survive whitespace normalization.
fn Parser::jsx_text(p : Parser, start : Int32) -> String raise Problem {
  let words = []
  let mut begin = start
  for end in start..<=p.i {
    if end != p.i && !line(p.src[end].to_int()) {
      continue
    }
    let row = p.src[begin:end]
    let visible = if begin == start { row } else { row.trim_start() }
    let piece = if end == p.i { visible } else { visible.trim_end() }
    if !piece.is_empty() {
      let offset = end - visible.length()
      words.push(p.jsx_decode(piece.to_owned(), offset))
    }
    begin = end + 1
  }
  words.join(" ")
}

///|
/// Use the classic h(tag, props, ...children) calling convention. Tag text
/// has its own scanning mode. Never treat it as JavaScript or as an import.
fn Parser::element(p : Parser) -> String raise Problem {
  p.enter()
  let fragment = p.c() == 62
  let tag = if fragment { "" } else { p.jsx_name() }
  let first = if fragment { 0 } else { tag[0].to_int() }
  let component = first >= 65 && first <= 90
  if component && tag.contains("-") {
    raise p.err("invalid component")
  }
  let ctor = if fragment {
    "Fragment"
  } else if component {
    tag
  } else {
    Json(tag).stringify()
  }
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
    if p.eat("{") {
      p.skip()
      if p.c() != 46 || p.at(1) != 46 || p.at(2) != 46 {
        raise p.err("expected ... in JSX spread")
      }
      p.i += 3
      let source = p.expr(0)
      p.expect("}")
      // Preserve evaluation order, including two spreads of the same object.
      props.push("..." + source)
      continue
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
        if s.contains("\\") {
          raise p.err("use a string expression here")
        }
        if s.contains("&") {
          let raw = s[1:s.length() - 1].to_owned()
          Json(p.jsx_decode(raw, p.i - s.length() + 1)).stringify()
        } else {
          s
        }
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
        123 => {
          p.i += 1
          // JSX empty expression containers, including comments, add no child.
          if !p.eat("}") {
            args.push(p.expr(0))
            p.expect("}")
          }
        }
        60 => {
          p.i += 1
          if p.c() == 47 {
            p.i += 1
            if fragment {
              if p.c() != 62 {
                raise p.err("expected </>")
              }
            } else if p.c() == 62 || p.jsx_name() != tag {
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
            if p.c() == 125 || p.c() == 62 {
              raise p.err("use a JSX expression for special text")
            }
            p.i += 1
          }
          let text = p.jsx_text(start)
          if text != "" {
            args.push(Json(text).stringify())
          }
        }
      }
    }
  }
  p.depth -= 1
  "h(" + args.join(", ") + ")"
}
