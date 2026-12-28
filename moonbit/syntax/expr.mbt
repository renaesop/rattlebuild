///|
/// Consume a deliberately small TS type grammar only in declaration positions.
/// An object literal's colon or a conditional's colon never reaches this parser.
fn Parser::type_expr(p : Parser) -> Unit raise Problem {
  p.enter()
  while true {
    if p.eat("{") {
      while !p.eat("}") {
        ignore(p.eat("readonly"))
        ignore(p.name())
        ignore(p.eat("?"))
        p.expect(":")
        p.type_expr()
        if !p.eat(",") && !p.eat(";") {
          p.expect("}")
          break
        }
      }
    } else {
      let word = p.take()
      if word == "" ||
        !(letter(word[0].to_int()) ||
        word.has_prefix("\"") ||
        word.has_prefix("'")) {
        raise p.err("expected type")
      }
      if p.eat("<") {
        p.type_expr()
        while p.eat(",") {
          p.type_expr()
        }
        p.skip()
        if p.c() != 62 {
          raise p.err("expected end of type arguments")
        }
        p.i += 1
      }
    }
    while p.eat("[") {
      p.expect("]")
    }
    if !p.eat("|") {
      break
    }
  }
  p.depth -= 1
}

///|
fn Parser::annotation(p : Parser) -> Unit raise Problem {
  if p.ts && p.eat(":") {
    p.type_expr()
  }
}

///|
fn Parser::params(p : Parser) -> String raise Problem {
  let args = []
  p.expect("(")
  while !p.eat(")") {
    p.skip()
    let rest = p.c() == 46 && p.at(1) == 46 && p.at(2) == 46
    if rest {
      p.i += 3
    }
    let name = p.ident()
    if args.contains(name) {
      raise p.err("duplicate parameter")
    }
    if rest {
      args.push("..." + name)
      p.annotation()
      p.expect(")")
      break
    }
    args.push(name)
    if p.ts && p.eat("?") {
      p.expect(":")
      p.type_expr()
    } else {
      p.annotation()
    }
    if !p.eat(",") {
      p.expect(")")
      break
    }
  }
  p.annotation()
  "(" + args.join(", ") + ")"
}

///|
fn precedence(op : String) -> Int32 {
  match op {
    "??" | "||" => 1
    "&&" => 2
    "===" | "!==" => 3
    "<" | "<=" | ">" | ">=" => 4
    "+" | "-" => 5
    "*" | "/" | "%" => 6
    _ => 0
  }
}

///|
fn Parser::exprs(p : Parser, end : String) -> String raise Problem {
  let parts = []
  while !p.eat(end) {
    parts.push(p.expr(0))
    if !p.eat(",") {
      p.expect(end)
      break
    }
  }
  parts.join(", ")
}

///|
fn Parser::object(p : Parser) -> String raise Problem {
  let entries = []
  while !p.eat("}") {
    let name = p.ident()
    if name == "__proto__" {
      raise p.err("unsupported property")
    }
    if p.eat(":") {
      entries.push(name + ": " + p.expr(0))
    } else {
      entries.push(name)
    }
    if !p.eat(",") {
      p.expect("}")
      break
    }
  }
  "({" + entries.join(", ") + "})"
}

///|
/// Only speculate across a parameter list. A failed probe restores both
/// cursor and recursion budget before parsing a grouped expression.
fn Parser::arrow_head(p : Parser) -> String? {
  let saved = p.i
  let depth = p.depth
  let head = try {
    let names = p.params()
    if p.eat("=>") {
      Some(names)
    } else {
      None
    }
  } catch {
    _ => None
  }
  if head is None {
    p.i = saved
    p.depth = depth
  }
  head
}

///|
fn Parser::atom(p : Parser, min : Int32) -> String raise Problem {
  p.skip()
  let c = p.c()
  if c < 0 {
    raise p.err("expected expression")
  }
  if digit(c) || c == 34 || c == 39 {
    return p.take()
  }
  if p.peek() == "(" {
    if min == 0 && p.arrow_head() is Some(head) {
      if p.peek() == "{" {
        raise p.err("arrow blocks are not supported")
      }
      return "(" + head + " => " + p.expr(0) + ")"
    }
    p.expect("(")
    let inner = p.expr(0)
    p.expect(")")
    return "(" + inner + ")"
  }
  if p.eat("[") {
    return "[" + p.exprs("]") + "]"
  }
  if p.eat("{") {
    return p.object()
  }
  if p.jsx && p.eat("<") {
    return p.element()
  }
  match p.peek() {
    "-" | "+" | "!" | "typeof" | "void" =>
      "(" + p.take() + " " + p.expr(7) + ")"
    "true" | "false" | "null" => p.take()
    _ => {
      let name = p.ident()
      if min == 0 && p.eat("=>") {
        if p.peek() == "{" {
          raise p.err("arrow blocks are not supported")
        }
        return "(" + name + " => " + p.expr(0) + ")"
      }
      name
    }
  }
}

///|
/// Precedence climbing with direct JS emission. Lower a ?? b to an arrow
/// invocation so a runs once and b stays lazy. The generated name is fresh.
fn Parser::expr(
  p : Parser,
  min : Int32,
  nullish_rhs~ : Bool = false,
) -> String raise Problem {
  p.enter()
  let mut left = p.atom(min)
  let mut mixed = ""
  let mut count = 0
  while true {
    count += 1
    if count > 128 {
      raise p.err("expression chain limit")
    }
    if p.eat(".") {
      left = "(" + left + ")." + p.name()
      continue
    }
    if p.eat("(") {
      left = left + "(" + p.exprs(")") + ")"
      continue
    }
    if p.eat("[") {
      left = left + "[" + p.expr(0) + "]"
      p.expect("]")
      continue
    }
    let op = p.peek()
    let prec = precedence(op)
    if prec == 0 || prec < min {
      break
    }
    if prec <= 2 {
      let kind = if op == "??" { "nullish" } else { "logical" }
      if (nullish_rhs && kind == "logical") || (mixed != "" && mixed != kind) {
        raise p.err("group ?? and logical operators")
      }
      mixed = kind
    }
    ignore(p.take())
    let right = p.expr(prec + 1, nullish_rhs=op == "??")
    if op == "??" {
      let v = p.temp
      left = "((\{v}) => \{v} === null || \{v} === void 0 ? \{right} : \{v})(\{left})"
    } else {
      left = "(\{left} \{op} \{right})"
    }
  }
  if min == 0 && p.eat("?") {
    let yes = p.expr(0)
    p.expect(":")
    left = "(\{left} ? \{yes} : " + p.expr(0) + ")"
  }
  p.depth -= 1
  left
}
