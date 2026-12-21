import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

function inventory(report) {
  const result = new Map()
  for (const group of ['passed','failed']) {
    assert.ok(Array.isArray(report[group]),'Missing result list')
    for (const id of report[group]) {
      assert.equal(typeof id, 'string')
      assert.ok(id && !result.has(id),'Empty or duplicate test ID')
      result.set(id,group)
    }
  }
  assert.ok(result.size,'Empty test inventory')
  return result
}

// This measures change since a previous run. A previously failing test
// still fails the strict runner even if this comparison finds no regression.
export function compare(previous, current) {
  assert.equal(current.selection,'all','Comparison needs a complete run')
  assert.equal(current.commit,previous.commit,'Different upstream commit')
  const before = inventory(previous)
  const after = inventory(current)
  const missing = [], regressions = [], fixed = [], added = []
  for (const [id, status] of before) {
    if (!after.has(id)) missing.push(id)
    else if (status !== after.get(id)) {
      if (status === 'passed') regressions.push(id)
      else fixed.push(id)
    }
  }
  for (const id of after.keys()) if (!before.has(id)) added.push(id)
  return {missing,regressions,fixed,added}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = path => JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'))
  const baseline = read('../test/upstream/linux-baseline.json')
  const report = read('../.tools/upstream.json')
  const changes = compare(baseline,report)
  console.log('## Changes since the Linux baseline\n')
  for (const [name,ids] of Object.entries(changes)) console.log('- ' + ids.length + ' ' + name)
  if (changes.missing.length || changes.regressions.length) process.exitCode = 1
}
