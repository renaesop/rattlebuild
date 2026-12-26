///|
/// An exact match in the virtual input directory. There is no implicit
/// package search, prefix matching, redirection or network fallback.
#derive(@json.FromJson)
priv struct Binding {
  name : String
  file : String
}

///|
fn valid_binding_name(name : String) -> Bool {
  if name.is_empty() || name.has_prefix(".") {
    return false
  }
  let parts = name.split("/").map(s => s.to_owned()).collect()
  for i, part in parts {
    if i == 0 && part.has_prefix("@") {
      if parts.length() == 1 {
        return false
      }
      if part.length() > 1 && !valid_name(part[1:].to_owned()) {
        return false
      }
    } else if !valid_name(part) {
      return false
    }
  }
  true
}

///|
fn bind_imports(plan : Plan, bindings : Array[Binding]) -> Unit raise LinkError {
  for binding in bindings {
    let name = binding.name
    let file = binding.file
    if !valid_binding_name(name) {
      raise Bad("invalid import alias: " + name)
    }
    if plan.bindings.contains(name) {
      raise Bad("duplicate import alias: " + name)
    }
    if !plan.all.contains(file) {
      raise Bad("missing alias target: \{name} -> \{file}")
    }
    plan.bindings[name] = file
  }
}

///|
/// The bool marks whether a reachable file actually used this exact id.
fn bind_host(plan : Plan, external : Array[String]) -> Unit raise LinkError {
  for name in external {
    if !valid_binding_name(name) {
      raise Bad("invalid host import: " + name)
    }
    if plan.host.contains(name) || plan.bindings.contains(name) {
      raise Bad("conflicting host import: " + name)
    }
    plan.host[name] = false
  }
}
