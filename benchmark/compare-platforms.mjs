import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const native = process.argv[2] === '--native'
const targets = native ? ['linux-x64', 'linux-riscv64'] : ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'linux-riscv64']
const reports = process.argv.slice(native ? 3 : 2).map(file => JSON.parse(readFileSync(file, 'utf8')))
assert.deepEqual(reports.map(r => r.platform).sort(), targets.toSorted())
if (native) for (const r of reports) assert.equal(r.execution, 'native')
const reference = reports.find(r => r.platform === 'linux-x64')
const outputs = report => report.results.map(({ ms, ...other }) => other)
assert.equal(reference.results.length, 8)
console.log('### Cross-platform frontend builds\n')
console.log('| Target | Node | Runtime | TSX first (ms) | Repeat | One edit | All edited |')
console.log('| --- | --- | --- | ---: | ---: | ---: | ---: |')
for (const report of reports) {
  for (const key of ['wasm', 'host', 'css']) assert.equal(report[key], reference[key], report.platform + ' ' + key)
  assert.deepEqual(outputs(report), outputs(reference), report.platform + ' output mismatch')
  const timings = report.results.filter(r => r.graph === 'tsx').map(r => r.ms)
  assert.equal(timings.length, 4)
  console.log('|', [report.platform, report.node, report.execution, ...timings].join(' | '), '|')
}
console.log('\nAll eight JS and TSX bundles and the CSS transform matched byte for byte across targets.')
console.log('Each timing is a single build. QEMU includes CPU emulation overhead.')

// Reports recorded before the linker was added can still be compared together.
if (reports.some(r => r.moonbit)) {
  assert.equal(reference.moonbit?.outputs.length, 5)
  console.log('\n### MoonBit JS linker · 65 files · 9 paired edits\n')
  console.log('| Target | Runtime | Full median (ms) | Card1 edit median (ms) | Full / edit |')
  console.log('| --- | --- | ---: | ---: | ---: |')
  for (const { platform, execution, moonbit } of reports) {
    assert.equal(moonbit?.manifest, reference.moonbit.manifest, platform + ' linker mismatch')
    assert.deepEqual(moonbit.outputs, reference.moonbit.outputs, platform + ' ESM mismatch')
    assert.equal(moonbit.samples.length, 9)
    const { full, edit } = moonbit.medianMs
    console.log('|', [platform, execution, full, edit, moonbit.speedup + '×'].join(' | '), '|')
  }
  console.log('\nAll five ESM graphs matched across targets. Timings exclude file I/O and execution.')
}
