import { test } from 'node:test'
import assert from 'node:assert/strict'
import { context, build } from './portable.mjs'

// A JS output module cannot satisfy a JSON attribute. Reject the call before
// the host tries to run it. The same live session must recover after an edit.
for (const entry of ['main.js', 'main.tsx']) {
  test(entry + ' checks dynamic import options before emission', async () => {
    const rebuild = context()
    const files = { 'data.js': 'export const n = 42' }
    const input = { entry, files }
    const source = options => "export const load = () => import('./data.js', " + options + ")"
    files[entry] = source('/* trailing */')
    const ok = await rebuild(input)
    assert.deepEqual(ok.files.find(f => f.source === entry).links, ['data.js'])
    for (const options of ["{ with: { type: 'json' } }", 'options', '/* opts */ getOptions()']) {
      files[entry] = source(options)
      await assert.rejects(rebuild(input), { message: 'Unsupported dynamic import options: ' + entry })
    }
    files[entry] = 'export const url = import.meta.url'
    await assert.rejects(rebuild(input), /Literal ESM/)
    files[entry] = 'export const load = name => import(name)'
    await assert.rejects(rebuild(input), /Literal ESM/)
    files[entry] = source('/* trailing */')
    assert.deepEqual(await rebuild(input), ok)
    files['data.js'] = 'export const n = 43'
    assert.deepEqual(await rebuild(input), await build(input))
  })
}
