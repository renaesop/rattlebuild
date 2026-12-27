// Compare a real C host, the JS batch entry and the streamed MoonBit linker.
// Requires a POSIX C compiler and the pinned MoonBit SDK. No npm install.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { endianness, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { frontend, frontendOptions } from '../benchmark/frontend.mjs'
import { transform } from '../index.mjs'
import { compiler } from './frontend.mjs'
import { newSession, link } from './portable/linker.mjs'
import { parse, init } from './portable/lexer.mjs'

const root = fileURLToPath(new URL('./', import.meta.url))
const sdk = process.env.MOON_HOME
assert.ok(sdk, 'Set MOON_HOME to the MoonBit toolchain directory')
await init()
const dir = mkdtempSync(join(tmpdir(), 'rattlebuild-native-'))
const host = join(dir, 'probe')
const order = bytes => endianness() === 'LE' ? bytes : bytes.swap16()
function compare(text) {
  const input = order(Buffer.from(text, 'utf16le'))
  const output = order(execFileSync(host, { input })).toString('utf16le')
  assert.deepEqual(JSON.parse(output), JSON.parse(link(text)))
  return JSON.parse(output)
}
try {
  execFileSync('moon', ['build', '--target', 'native', '--release'], {cwd:root, stdio:'inherit'})
  execFileSync(process.env.CC || 'cc', [
    '-std=c11', '-Wall', '-Wextra', '-Werror', '-isystem', join(sdk, 'include'),
    'native_probe.c', '_build/native/release/build/rattlebuild-moon.a', '-o', host,
    ...(process.platform === 'linux' ? ['-lm', '-ldl', '-pthread'] : [])
  ], {cwd:root, stdio:'inherit'})
  for (const edit of [0, 1, 2]) {
    const modules = []
    const build = compiler(parse, raw => {
      const step = newSession(raw)
      return incoming => {
        if (incoming) modules.push(JSON.parse(incoming))
        return step(incoming)
      }
    }, transform)
    const {files, expected} = frontend(edit)
    const entry = 'entry.js'
    const streamed = await build({files, entry, ...frontendOptions})
    assert.equal(modules.length, 65)
    const actual = compare(JSON.stringify({roots:[entry], files:modules.reverse()}))
    assert.deepEqual(actual, streamed)
    assert.equal(actual.files.length, 65)
    // Run only the repository's own test graph, under a fresh URL each time.
    const dest = mkdtempSync(join(dir, 'out-'))
    for (const item of actual.files) {
      assert.match(item.name, /^m[0-9]+\.mjs$/)
      writeFileSync(join(dest, item.name), item.code, {flag:'wx'})
    }
    assert.match(actual.entry, /^m[0-9]+\.mjs$/)
    delete globalThis.bundleResult
    await import(pathToFileURL(join(dest, actual.entry)))
    assert.equal(globalThis.bundleResult, expected)
    console.log(JSON.stringify({edit, modules:modules.length, result:globalThis.bundleResult, expected}))
  }
  const code = 'export default "南京 🐻"'
  const unicode = compare(JSON.stringify({roots:['a.js'], files:[{path:'a.js', code, refs:[]}]}))
  assert.equal(unicode.files[0].code, code)
  assert.ok(compare('{"roots":["missing.js"],"files":[]}').error)
  assert.ok(compare('{').error)
  console.log('PASS 3 graphs, Unicode, missing entry and malformed JSON')
} finally {
  delete globalThis.bundleResult
  rmSync(dir, {recursive:true, force:true})
}
