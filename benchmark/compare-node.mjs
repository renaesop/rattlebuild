// Compare a published package and this checkout using the same Node worker.
// Alternate their order to reduce the effect of host load on the comparison.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fixture } from './workload.mjs'

const baseline = resolve(process.argv[2] || 'examples/frontend/node_modules/rattlebuild')
const source = fileURLToPath(new URL('../', import.meta.url))
const worker = fileURLToPath(new URL('worker.mjs', import.meta.url))
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const median = values => +values.sort((a, b) => a - b)[values.length >> 1].toFixed(2)
const reports = [baseline, source].map(root => ({
  version: JSON.parse(readFileSync(join(root, 'package.json'))).version,
  js: hash(join(root, 'index.mjs')),
  wasm: hash(join(root, 'dist/rattlebuild.wasm')),
  samples: [],
}))

const dir = mkdtempSync(join(tmpdir(), 'rattlebuild-node-'))
try {
  for (const [name, text] of Object.entries(fixture().files)) writeFileSync(join(dir, name), text)
  for (let round = 0; round < 5; round++) {
    for (const i of round % 2 ? [1, 0] : [0, 1]) {
      const entry = pathToFileURL(join(i ? source : baseline, 'index.mjs')).href
      const { cold, warm, oneEdit, allEdited, code } =
        JSON.parse(execFileSync(process.execPath, [worker, entry, dir], { timeout: 120000 }))
      reports[i].samples.push({ cold, warm, oneEdit, allEdited, bytes: Buffer.byteLength(code) })
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

for (const report of reports) {
  report.medians = Object.fromEntries(['cold', 'warm', 'oneEdit', 'allEdited'].map(key =>
    [key, median(report.samples.flatMap(sample => sample[key]))]))
}
console.log(JSON.stringify({ node: process.version, baseline: reports[0], source: reports[1] }, null, 2))
