import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const native = process.argv[2] === '--native'
const targets = native ? ['linux-x64', 'linux-riscv64'] : [
  'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64', 'linux-riscv64',
]
const reports = process.argv.slice(native ? 3 : 2).map(file => JSON.parse(readFileSync(file, 'utf8')))
assert.deepEqual(reports.map(r => r.platform).sort(), targets.toSorted())
const reference = reports.find(r => r.platform === 'linux-x64')
const outputs = report => report.results.map(({ ms, ...other }) => other)
assert.equal(reference.results.length, 8)
console.log('### Cross-platform frontend builds\n')
console.log('| Target | Node | Runtime | TSX first (ms) | Repeat | One edit | All edited |')
console.log('| --- | --- | --- | ---: | ---: | ---: | ---: |')
for (const report of reports) {
  if (!native && report.platform === 'linux-riscv64') assert.match(report.execution, /^qemu-riscv64 /)
  else assert.equal(report.execution, 'native')
  for (const key of ['wasm', 'host', 'css']) assert.equal(report[key], reference[key], report.platform + ' ' + key)
  assert.deepEqual(outputs(report), outputs(reference), report.platform + ' output mismatch')
  const timings = report.results.filter(r => r.graph === 'tsx').map(r => r.ms)
  assert.equal(timings.length, 4)
  console.log('|', [report.platform, report.node, report.execution, ...timings].join(' | '), '|')
}
console.log('\nAll eight JS and TSX bundles and the CSS transform matched byte for byte across targets.')
console.log('Native timings are medians of three fresh Node processes. QEMU timings include emulation and use one trial.')
