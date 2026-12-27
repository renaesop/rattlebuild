///|
/// Parent paths are sufficient to reconstruct a witness without serializing
/// an entire dependency chain at each vertex. The root has an empty parent.
#derive(ToJson, Eq)
priv struct Visit {
  source : String
  parent : String
  depth : Int32
}

///|
#derive(ToJson, Eq)
priv struct EntryRoute {
  root : String
  visits : Array[Visit]
}

///|
/// A static edge costs zero, import() costs one. Drain the whole static
/// frontier before committing a deferred edge, even if it appeared first.
/// The first committed route therefore has the fewest lazy boundaries.
/// Each importer is expanded once per reachable entry. No call-stack walk.
fn entry_route(plan : Plan, root : String) -> EntryRoute {
  let visits : Array[Visit] = [{ source: root, parent: "", depth: 0, }]
  let seen : Map[String, Bool] = Map([])
  seen[root] = true
  let mut cursor = 0
  let delayed : Array[Visit] = []
  while cursor < visits.length() {
    let parent = visits[cursor].source
    let depth = visits[cursor].depth
    for i, edge in plan.all[parent].refs {
      let source = plan.graph[parent][i]
      if !seen.contains(source) {
        if edge.deferred {
          delayed.push({ source, parent, depth: depth + 1, })
        } else {
          seen[source] = true
          visits.push({ source, parent, depth, })
        }
      }
    }
    cursor += 1
    if cursor == visits.length() {
      for v in delayed {
        if !seen.contains(v.source) {
          seen[v.source] = true
          visits.push(v)
        }
      }
      delayed.clear()
    }
  }
  { root, visits, }
}
