// Use fresh Node processes so every TSX first build includes initialization.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { medians } from './platform-report.mjs'

const script = fileURLToPath(new URL('platform.mjs', import.meta.url))
const trials = Array.from({ length: 3 }, () => JSON.parse(execFileSync(
  process.execPath, [script, process.argv[2] || '', '--host-only'], { stdio: ['ignore', 'pipe', 'inherit'] }
)))
const samples = trials.map(report => report.results.map(row => row.ms))
const [reference, ...others] = trials.map(({ results, ...metadata }) => ({
  ...metadata, results: results.map(({ ms, ...row }) => row),
}))
for (const trial of others) assert.deepEqual(trial, reference, 'Platform output changed between trials')
const times = medians(samples)
const results = reference.results.map((row, i) => ({ ...row, ms: times[i] }))
const { measureMoonBit } = await import('./moonbit.mjs')
const moonbit = await measureMoonBit()
console.error(reference.platform, 'MoonBit JS, 65 files, median ms', moonbit.medianMs)
console.log(JSON.stringify({ ...reference, results, samples, moonbit }, null, 2))
