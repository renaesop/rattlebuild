// Run exactly the same compiler and generated frontend projects on each
// host. Timings are single-run diagnostics, never pass/fail thresholds.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { machine, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture, options } from './workload.mjs'
import { frontend, frontendOptions } from './frontend.mjs'

const platform = process.platform + '-' + process.arch
if (process.argv[2]) assert.equal(platform, process.argv[2], 'Unexpected Node target')
if (platform === 'linux-riscv64') assert.equal(machine(), 'riscv64', 'Expected a riscv64 host')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const root = new URL('../', import.meta.url)
const report = {
  platform, node: process.version, v8: process.versions.v8,
  machine: machine(),
  wasm: hash(readFileSync(new URL('dist/rattlebuild.wasm', root))),
  host: hash(readFileSync(new URL('index.mjs', root))),
  results: [],
}
const dir = mkdtempSync(join(realpathSync(tmpdir()), 'rattlebuild-platform-'))
try {
  for (const [graph, generate, config] of [['tsx', frontend, frontendOptions], ['js', fixture, {}]]) {
    let previous = {}
    for (const [stage, edit] of [['first', 0], ['repeat', 0], ['oneEdit', 1], ['allEdited', 2]]) {
      const { files, expected } = generate(edit)
      let changed = 0
      for (const [name, text] of Object.entries(files)) {
        if (previous[name] === text) continue
        changed++
        writeFileSync(join(dir, name), text)
      }
      previous = files
      assert.equal(changed, stage === 'repeat' ? 0 : stage === 'oneEdit' ? 1 : 65)
      const start = performance.now()
      const { build } = await import('../index.mjs')
      await build({ ...options, ...config, absWorkingDir: dir, write: true, outfile: 'out.js' })
      const ms = +(performance.now() - start).toFixed(2)
      const output = readFileSync(join(dir, 'out.js'))
      // Only execute our two repository-owned generated fixtures.
      delete globalThis.bundleResult
      Function(output.toString())()
      assert.equal(globalThis.bundleResult, expected)
      delete globalThis.bundleResult
      const row = { graph, stage, changed, ms, bytes: output.length, sha256: hash(output), expected }
      report.results.push(row)
      console.error(platform, graph, stage, ms, 'ms', output.length, 'bytes', row.sha256.slice(0, 12))
    }
  }
  const { transformSync, stop } = await import('../index.mjs')
  assert.throws(() => transformSync(' '.repeat(256 * 1024 + 1)), /256 KiB/)
  const css = transformSync('a { color: #ff0000 }', { loader: 'css', minify: true }).code
  assert.equal(css.trim(), 'a{color:red}')
  report.css = hash(css)
  await stop()
  // The three-process sampler runs the linker once after collecting all host timings.
  if (!process.argv.includes('--host-only')) {
    const { measureMoonBit } = await import('./moonbit.mjs')
    report.moonbit = await measureMoonBit()
    console.error(platform, 'MoonBit JS, 65 files, median ms', report.moonbit.medianMs)
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
