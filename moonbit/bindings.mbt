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

///|
/// Extract a package by complete path segments. The virtual "@/x" alias
/// is not a package, nor are URI schemes, dot segments or relative files.
fn package_name(spec : String) -> String? {
  if !valid_binding_name(spec) || spec.has_prefix("@/") {
    return None
  }
  let parts = spec.split("/").map(s => s.to_owned()).collect()
  if spec.has_prefix("@") {
    Some(parts[0] + "/" + parts[1])
  } else {
    Some(parts[0])
  }
}

///|
fn bind_packages(plan : Plan, names : Array[String]) -> Unit raise LinkError {
  for name in names {
    if package_name(name) != Some(name) {
      raise Bad("expected package root: " + name)
    }
    if plan.packages.contains(name) {
      raise Bad("duplicate package: " + name)
    }
    plan.packages[name] = true
  }
}

///|
fn host_package(plan : Plan, spec : String) -> Bool {
  if plan.packages.is_empty() {
    return false
  }
  match package_name(spec) {
    Some(name) => plan.packages.contains(name)
    None => false
  }
}
