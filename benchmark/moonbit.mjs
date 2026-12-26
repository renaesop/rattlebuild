// Exercise the released MoonBit JS target using the same trusted 65-file input
// as platform.mjs. No installation, network access or external source text.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { frontend, frontendOptions } from './frontend.mjs'
import { inputs } from '../moonbit/portable-inputs.mjs'

const sha = value => createHash('sha256').update(value).digest('hex')
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const fixed = n => +n.toFixed(3)

async function execute(result, expected) {
  // Each import gets its own directory so Node cannot reuse the last build.
  const dir = mkdtempSync(join(tmpdir(), 'moonbit-tsx-'))
  try {
    assert.equal(result.files.length, 65)
    assert.ok(result.files.some(file => file.name === result.entry))
    for (const file of result.files) {
      assert.match(file.name, /^m[0-9]+\.mjs$/)
      writeFileSync(join(dir, file.name), file.code, { flag: 'wx' })
    }
    delete globalThis.bundleResult
    await import(pathToFileURL(join(dir, result.entry)))
    assert.equal(globalThis.bundleResult, expected)
  } finally {
    delete globalThis.bundleResult
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function measureMoonBit() {
  const read = name => readFileSync(new URL('../moonbit/portable/' + name, import.meta.url))
  const manifest = JSON.parse(read('manifest.json'))
  assert.deepEqual(inputs(), manifest.inputs, 'Rebuild with node moonbit/make-portable.mjs')
  for (const file of ['linker.mjs', 'lexer.mjs', 'NOTICES.txt']) {
    assert.equal(sha(read(file)), manifest.outputs[file], file + ' differs from the portable build')
  }
  const { build, context } = await import('../moonbit/portable.mjs')
  const warm = context()
  const outputs = []
  const cases = [0, 1, 2].map(edit => {
    const { files, expected } = frontend(edit)
    return { input: { files, entry: 'entry.js', ...frontendOptions }, expected }
  })
  for (const [stage, edit] of [['first', 0], ['repeat', 0], ['oneEdit', 1], ['allEdited', 2], ['restore', 0]]) {
    const { input, expected } = cases[edit]
    const result = await warm(input)
    assert.deepEqual(result, await build(input))
    await execute(result, expected)
    outputs.push({ stage, expected, files: result.files.length, sha256: sha(JSON.stringify(result)) })
  }
  // Change Card1 on every call. Exclude writes, execution and comparisons.
  const samples = []
  const warmups = 2
  const rounds = 9
  for (let i = 0; i < rounds + warmups; i++) {
    const { input } = cases[i % 2 === 0 ? 1 : 0]
    const times = {}, result = {}
    for (const mode of i % 2 ? ['edit', 'full'] : ['full', 'edit']) {
      const fn = mode === 'edit' ? warm : build
      const start = performance.now()
      result[mode] = await fn(input)
      times[mode] = fixed(performance.now() - start)
    }
    assert.deepEqual(result.edit, result.full)
    if (i >= warmups) samples.push(times)
  }
  const full = median(samples.map(s => s.full))
  const edit = median(samples.map(s => s.edit))
  return { target: 'MoonBit JS', manifest: sha(read('manifest.json')), outputs,
    warmups, samples, medianMs: { full, edit }, speedup: fixed(full / edit) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await measureMoonBit(), null, 2))
}
