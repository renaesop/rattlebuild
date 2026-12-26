import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { validateReport } from '../benchmark/platform-report.mjs'

const data = JSON.parse(readFileSync(new URL('../benchmark/platforms.json', import.meta.url)))
function report(host) {
  const { wasm, css, outputs } = data
  return {
    platform: host.platform, machine: host.machine,
    host: data.host, wasm, css, samples: structuredClone(host.samples),
    results: outputs.map((row, i) => ({ ...row, ms: host.ms[i] })),
  }
}

test('recorded platform timings match three complete trials', () => {
  for (const host of data.hosts) validateReport(report(host))
})

test('incomplete digests, missing trials and incorrect medians cannot pass comparison', () => {
  const host = data.hosts.find(row => row.platform === 'linux-riscv64')
  for (const corrupt of [
    r => { delete r.samples }, r => r.samples.pop(), r => r.samples[1].pop(),
    r => { r.samples[0][0] = -1 }, r => { r.samples[1][1] = Infinity },
    r => { delete r.results[0].ms }, r => { r.results[3].ms++ },
    r => { delete r.css }, r => { delete r.wasm }, r => { r.host = 'invalid' },
    r => { delete r.results[1].sha256 }, r => r.results.reverse(),
    r => { r.machine = 'x86_64' },
  ]) {
    const broken = report(host)
    corrupt(broken)
    assert.throws(() => validateReport(broken), assert.AssertionError)
  }
})
