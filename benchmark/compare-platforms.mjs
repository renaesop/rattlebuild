import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateReport } from './platform-report.mjs'

const riscv = process.argv[2] === '--riscv64'
const targets = riscv ? ['linux-x64', 'linux-riscv64'] : [
  'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64',
]
const reports = process.argv.slice(riscv ? 3 : 2).map(file => JSON.parse(readFileSync(file, 'utf8')))
assert.deepEqual(reports.map(r => r.platform).sort(), targets.toSorted())
const reference = reports.find(r => r.platform === 'linux-x64')
const outputs = report => report.results.map(({ ms, ...other }) => other)
for (const report of reports) validateReport(report)
console.log('### Cross-platform frontend builds\n')
console.log('| Target | Node | Machine | TSX first (ms) | Repeat | One edit | All edited |')
console.log('| --- | --- | --- | ---: | ---: | ---: | ---: |')
for (const report of reports) {
  for (const key of ['wasm', 'host', 'css']) assert.equal(report[key], reference[key], report.platform + ' ' + key)
  assert.deepEqual(outputs(report), outputs(reference), report.platform + ' output mismatch')
  const timings = report.results.filter(r => r.graph === 'tsx').map(r => r.ms)
  assert.equal(timings.length, 4)
  console.log('|', [report.platform, report.node, report.machine, ...timings].join(' | '), '|')
}
console.log('\nAll eight JS and TSX bundles and the CSS transform matched byte for byte across targets.')
console.log('Timings are medians of three fresh Node processes.')

// The linker has its own nine paired measurements after the host trials.
if (reports.some(r => r.moonbit)) {
  assert.match(reference.moonbit?.manifest, /^[a-f0-9]{64}$/)
  assert.equal(reference.moonbit.outputs.length, 5)
  for (const row of reference.moonbit.outputs) assert.match(row.sha256, /^[a-f0-9]{64}$/)
  console.log('\n### MoonBit JS linker · 65 files · 9 paired edits\n')
  console.log('| Target | Machine | Full median (ms) | Card1 edit median (ms) | Full / edit |')
  console.log('| --- | --- | ---: | ---: | ---: |')
  for (const { platform, machine, moonbit } of reports) {
    assert.equal(moonbit?.manifest, reference.moonbit.manifest, platform + ' linker mismatch')
    assert.deepEqual(moonbit.outputs, reference.moonbit.outputs, platform + ' ESM mismatch')
    assert.equal(moonbit.samples.length, 9)
    const { full, edit } = moonbit.medianMs
    console.log('|', [platform, machine, full, edit, moonbit.speedup + '×'].join(' | '), '|')
  }
  console.log('\nAll five ESM graphs matched across targets. Timings exclude file I/O and execution.')
}
