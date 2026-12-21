import { checkBudget, limit } from './budget.mjs'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'

function measure(wasm, js) {
  const binary = readFileSync(wasm)
  const runtime = readFileSync(js)
  assert.ok(WebAssembly.validate(binary), 'Invalid module in ' + wasm)
  const gzip = input => gzipSync(input, { level: 9 }).length
  return {
    wasm: binary.length,
    wasmGzip: gzip(binary),
    withJS: binary.length + runtime.length,
    withJSGzip: gzip(binary) + gzip(runtime),
  }
}

const ours = measure('dist/rattlebuild.wasm', 'index.mjs')
// Recorded by v0.1.0, before removing the reference package from this project.
const base = { wasm: 13978850, wasmGzip: 3726180, withJS: 14032885, withJSGzip: 3741507 }
console.table({ rattlebuild: ours, 'esbuild-wasm 0.28.2 (historical)': base })
console.log('Subset of esbuild functionality. Bytes, with gzip level 9 applied per file.')
console.log((100 * (1 - ours.wasm / base.wasm)).toFixed(2) + '% smaller Wasm')
console.log('Compressed browser payload uses ' + ours.withJSGzip + ' bytes. Goal < ' + limit + ' bytes.')
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
if (process.argv.includes('--development') && /-dev\.\d+$/.test(version)) {
  if (ours.withJSGzip >= limit) console.warn('::warning::Development payload exceeds the release budget by ' + (ours.withJSGzip - limit + 1) + ' bytes')
} else checkBudget(ours)
