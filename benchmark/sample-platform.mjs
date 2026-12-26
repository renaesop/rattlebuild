// Use fresh Node processes so every TSX first build includes initialization.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { medians } from './platform-report.mjs'

const script = fileURLToPath(new URL('platform.mjs', import.meta.url))
const trials = Array.from({ length: 3 }, () => JSON.parse(execFileSync(
  process.execPath, [script, ...process.argv.slice(2)], { stdio: ['ignore', 'pipe', 'inherit'] }
)))
const samples = trials.map(report => report.results.map(row => row.ms))
const [reference, ...others] = trials.map(({ results, ...metadata }) => ({
  ...metadata, results: results.map(({ ms, ...row }) => row),
}))
for (const trial of others) assert.deepEqual(trial, reference, 'Platform output changed between trials')
const times = medians(samples)
const results = reference.results.map((row, i) => ({ ...row, ms: times[i] }))
console.log(JSON.stringify({ ...reference, results, samples }, null, 2))
