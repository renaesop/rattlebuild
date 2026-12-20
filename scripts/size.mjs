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
const base = measure('node_modules/esbuild-wasm/esbuild.wasm', 'node_modules/esbuild-wasm/lib/browser.min.js')
const version = JSON.parse(readFileSync('node_modules/esbuild-wasm/package.json')).version
console.table({ rattlebuild: ours, ['esbuild-wasm ' + version]: base })
console.log('Subset of esbuild functionality. Bytes, with gzip level 9 applied per file.')
console.log((100 * (1 - ours.wasm / base.wasm)).toFixed(2) + '% smaller Wasm')
assert.ok(ours.wasm <= 128 * 1024, 'Wasm exceeds the 128 KiB budget')
assert.ok(ours.withJSGzip <= 56 * 1024, 'Compressed browser payload exceeds 56 KiB')
