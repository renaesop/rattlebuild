///|
/// Classify after resolving an alias so that 'theme' and './theme.css'
/// always obey the same rules. CSS modules need a different export model.
fn check_stylesheet(
  from : String,
  target : String,
  edge : Ref,
) -> Unit raise LinkError {
  if target.has_suffix(".module.css") {
    raise Bad("\{from}: CSS modules not supported: \{target}")
  }
  if edge.deferred || edge.sideEffect != Some(true) {
    raise Bad("\{from}: use a side-effect import for \{target}")
  }
}

///|
/// Keep each stylesheet at its original ESM import position. The browser
/// evaluates this module once per URL. Node renders without a DOM. Both
/// the path and stylesheet become quoted data, never a template literal.
fn stylesheet_module(path : String, css : String) -> String {
  let name = Json(path).stringify()
  let text = Json(css).stringify()
  (
    $|if (typeof document !== "undefined") {
    $|  const tag = document.createElement("style");
    $|  tag.setAttribute("data-rattlebuild", \{name});
    $|  tag.textContent = \{text};
    $|  document.head.appendChild(tag);
    $|}
    $|export {};
    $|
  )
}
