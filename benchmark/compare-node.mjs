// Compare a baseline package, this checkout and native esbuild using the same Node worker.
// Alternate their order to reduce the effect of host load on the comparison.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fixture } from './workload.mjs'
import { frontend } from './frontend.mjs'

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

reports.push({
  version: JSON.parse(readFileSync(new URL('node_modules/esbuild/package.json', import.meta.url))).version,
  samples: [],
})

const graph = process.argv[3] || 'js'
if (!['js', 'tsx'].includes(graph)) throw new Error('Expected js or tsx')
const { files, expected } = graph === 'tsx' ? frontend() : fixture()
const input = { graph, files: Object.keys(files).length, bytes: Buffer.byteLength(Object.values(files).join('')), expected }
const dir = mkdtempSync(join(tmpdir(), 'rattlebuild-node-'))
try {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  for (let round = 0; round < 15; round++) {
    for (const i of round % 2 ? [1, 2, 0] : [0, 2, 1]) {
      const entry = i === 2 ? 'esbuild' : pathToFileURL(join(i ? source : baseline, 'index.mjs')).href
      const { cold, warm, oneEdit, allEdited, code } =
        JSON.parse(execFileSync(process.execPath, [worker, entry, dir, graph], { timeout: 120000 }))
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
console.log(JSON.stringify({ node: process.version, input, baseline: reports[0], source: reports[1], native: reports[2] }, null, 2))
