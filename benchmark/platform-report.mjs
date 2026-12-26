import assert from 'node:assert/strict'

const stages = ['first', 'repeat', 'oneEdit', 'allEdited']
const graphs = ['tsx', 'js']
const size = stages.length * graphs.length

export function medians(samples) {
  assert.ok(Array.isArray(samples) && samples.length === 3, 'Expected three trials')
  for (const row of samples) {
    assert.ok(Array.isArray(row) && row.length === size, 'Expected eight timings per trial')
    assert.ok(row.every(ms => Number.isFinite(ms) && ms > 0), 'Invalid build timing')
  }
  return samples[0].map((_, i) => samples.map(row => row[i]).sort((a, b) => a - b)[1])
}

export function validateReport(report) {
  const digest = /^[a-f0-9]{64}$/
  for (const key of ['host', 'wasm', 'css']) assert.match(report[key], digest, 'Invalid ' + key + ' hash')
  if (report.platform === 'linux-riscv64') assert.equal(report.machine, 'riscv64')
  const expected = medians(report.samples)
  assert.equal(report.results.length, size)
  for (const [i, row] of report.results.entries()) {
    assert.equal(row.graph, graphs[Math.floor(i / stages.length)])
    assert.equal(row.stage, stages[i % stages.length])
    assert.match(row.sha256, digest, 'Invalid bundle hash')
    assert.equal(row.ms, expected[i], 'Incorrect median for ' + row.graph + ' ' + row.stage)
  }
}

export function validateMoonBit(linker) {
  assert.match(linker?.manifest, /^[a-f0-9]{64}$/, 'Missing or invalid MoonBit manifest hash')
  assert.deepEqual(linker.outputs.map(row => row.stage), [...stages, 'restore'])
  for (const row of linker.outputs) assert.match(row.sha256, /^[a-f0-9]{64}$/)
  assert.equal(linker.samples.length, 9)
  for (const mode of ['full', 'edit']) {
    const times = linker.samples.map(pair => pair[mode])
    assert.ok(times.every(ms => Number.isFinite(ms) && ms > 0), 'Invalid MoonBit ' + mode + ' timing')
    assert.equal(linker.medianMs[mode], times.sort((a, b) => a - b)[4])
  }
  const { full, edit } = linker.medianMs
  assert.equal(linker.speedup, +(full / edit).toFixed(3))
}
