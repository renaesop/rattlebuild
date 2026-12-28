///|
/// UTF-16 cursor. Lookahead never consumes JSX text beyond a tag boundary.
priv struct Parser {
  src : String
  path : String
  ts : Bool
  jsx : Bool
  mut i : Int32
  mut depth : Int32
  temp : String
}

///|
priv suberror Problem {
  Invalid(String)
}

///|
fn Parser::err(p : Parser, why : String) -> Problem {
  let mut row = 1
  let mut col = 1
  for i in 0..<p.i {
    let c = p.src[i].to_int()
    if c == 10 || c == 13 || c == 8232 || c == 8233 {
      if !(c == 10 && i > 0 && p.src[i - 1].to_int() == 13) {
        row += 1
      }
      col = 1
    } else {
      col += 1
    }
  }
  Invalid("\{p.path}:\{row}:\{col}: \{why}")
}

///|
fn Parser::enter(p : Parser) -> Unit raise Problem {
  p.depth += 1
  if p.depth > 96 {
    raise p.err("nesting limit")
  }
}

///|
fn Parser::at(p : Parser, delta : Int32) -> Int32 {
  let pos = p.i + delta
  if pos < p.src.length() {
    p.src[pos].to_int()
  } else {
    -1
  }
}

///|
fn Parser::c(p : Parser) -> Int32 {
  p.at(0)
}

///|
fn line(c : Int32) -> Bool {
  c == 10 || c == 13 || c == 8232 || c == 8233
}

///|
fn space(c : Int32) -> Bool {
  c == 32 || (c >= 9 && c <= 13) || line(c) || c == 65279
}

///|
fn letter(c : Int32) -> Bool {
  (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c == 95 || c == 36
}

///|
fn digit(c : Int32) -> Bool {
  c >= 48 && c <= 57
}

///|
fn Parser::skip(p : Parser) -> Unit raise Problem {
  while true {
    if space(p.c()) {
      p.i += 1
    } else if p.c() == 47 && p.at(1) == 47 {
      while p.c() >= 0 && !line(p.c()) {
        p.i += 1
      }
    } else if p.c() == 47 && p.at(1) == 42 {
      p.i += 2
      while !(p.c() == 42 && p.at(1) == 47) {
        if p.c() < 0 {
          raise p.err("unclosed comment")
        }
        p.i += 1
      }
      p.i += 2
    } else {
      break
    }
  }
}

///|
fn Parser::quoted(p : Parser) -> Unit raise Problem {
  let q = p.c()
  p.i += 1
  while p.c() != q {
    if p.c() < 0 || line(p.c()) {
      raise p.err("unclosed string")
    }
    if p.c() == 92 {
      p.i += 1
      if ![34, 39, 47, 92, 98, 102, 110, 114, 116].contains(p.c()) {
        raise p.err("unsupported escape")
      }
    }
    p.i += 1
  }
  p.i += 1
}

///|
fn Parser::take(p : Parser) -> String raise Problem {
  p.skip()
  let start = p.i
  let a = p.c()
  if a < 0 {
    return ""
  }
  if letter(a) {
    while letter(p.c()) || digit(p.c()) {
      p.i += 1
    }
  } else if digit(a) {
    if a == 48 && digit(p.at(1)) {
      raise p.err("leading zero")
    }
    while digit(p.c()) {
      p.i += 1
    }
    if p.c() == 46 && digit(p.at(1)) {
      p.i += 1
      while digit(p.c()) {
        p.i += 1
      }
    }
  } else if a == 34 || a == 39 {
    p.quoted()
  } else {
    let b = p.at(1)
    if (a == 61 || a == 33) && b == 61 && p.at(2) == 61 {
      p.i += 3
    } else if (a == 61 && b == 62) ||
      ((a == 62 || a == 60) && b == 61) ||
      ((a == 63 || a == 38 || a == 124 || a == 43 || a == 45) && b == a) {
      p.i += 2
    } else if a > 127 {
      raise p.err("non-ASCII token outside a string or JSX")
    } else {
      p.i += 1
    }
  }
  p.src[start:p.i].to_owned()
}

///|
fn Parser::peek(p : Parser) -> String raise Problem {
  let pos = p.i
  let result = p.take()
  p.i = pos
  result
}

///|
fn Parser::eat(p : Parser, s : String) -> Bool raise Problem {
  let pos = p.i
  if p.take() == s {
    true
  } else {
    p.i = pos
    false
  }
}

///|
fn Parser::expect(p : Parser, s : String) -> Unit raise Problem {
  if !p.eat(s) {
    p.skip()
    raise p.err("expected '" + s + "'")
  }
}

///|
fn Parser::name(p : Parser) -> String raise Problem {
  p.skip()
  if !letter(p.c()) {
    raise p.err("expected identifier")
  }
  p.take()
}

///|
fn Parser::ident(p : Parser) -> String raise Problem {
  let s = p.name()
  match s {
    "await"
    | "break"
    | "case"
    | "catch"
    | "class"
    | "const"
    | "continue"
    | "debugger"
    | "default"
    | "delete"
    | "do"
    | "else"
    | "enum"
    | "export"
    | "extends"
    | "false"
    | "finally"
    | "for"
    | "function"
    | "if"
    | "import"
    | "in"
    | "instanceof"
    | "let"
    | "new"
    | "null"
    | "return"
    | "super"
    | "switch"
    | "this"
    | "throw"
    | "true"
    | "try"
    | "typeof"
    | "var"
    | "void"
    | "while"
    | "with"
    | "yield"
    | "eval"
    | "arguments"
    | "implements"
    | "interface"
    | "package"
    | "private"
    | "protected"
    | "public"
    | "static" => raise p.err("reserved identifier: " + s)
    _ => s
  }
}
