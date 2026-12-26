// Use fresh Node processes so every TSX first build includes initialization.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('platform.mjs', import.meta.url))
const trials = Array.from({ length: 3 }, () => JSON.parse(execFileSync(
  process.execPath, [script, ...process.argv.slice(2)], { stdio: ['ignore', 'pipe', 'inherit'] }
)))
const samples = trials.map(report => report.results.map(row => {
  assert.ok(Number.isFinite(row.ms) && row.ms > 0)
  const ms = row.ms
  delete row.ms
  return ms
}))
const [reference, ...others] = trials
for (const trial of others) assert.deepEqual(trial, reference, 'Platform output changed between trials')
for (const [i, row] of reference.results.entries()) {
  row.ms = samples.map(times => times[i]).sort((a, b) => a - b)[1]
}
console.log(JSON.stringify({ ...reference, samples }, null, 2))
