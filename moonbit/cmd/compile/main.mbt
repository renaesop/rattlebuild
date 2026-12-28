///|
fn main {
  let args = @env.args()
  guard args.last() is Some(payload) && payload.has_prefix("{") else {
    println(
      "usage: compile '{\"entry\":\"main.ts\",\"files\":{\"main.ts\":\"export default 42;\"}}'",
    )
    @env.exit(2)
  }
  let result = @syntax.compile(payload)
  println(result)
  let ok = @json.parse(result) catch { _ => @env.exit(1) }
  if ok is Object(fields) && fields.contains("error") {
    @env.exit(1)
  }
}
