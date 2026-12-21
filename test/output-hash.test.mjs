import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from '../index.mjs'

// Independent XXH64 reference values for the exact UTF-8 output strings.
// Exercise both sides of the 32-byte stripe boundary and a second stripe.
test('stdin outputs carry a hash of the final bytes', async () => {
  for (const [source, text, hash] of [
    ['', '', 'menYUTfbRu8'],
    ['42', '42;\n', 'teJ0ooLodPs'],
    ['var x=1', 'var x = 1;\n', 'wfEb97h1wdw'],
    ['console.log("🚀")', 'console.log("🚀");\n', 'DoTzaTx4sRc'],
    ['console.log("01234567890123")', 'console.log("01234567890123");\n', 'VavB4bo4Kqw'],
    ['console.log("012345678901234")', 'console.log("012345678901234");\n', 'v1sbX0BM3x4'],
    ['console.log("0123456789012345")', 'console.log("0123456789012345");\n', 'PIXIzmmS4kc'],
    ['console.log("1234567890123456789012345678901234567890123456789")',
      'console.log("1234567890123456789012345678901234567890123456789");\n', '512lhn3LW7U'],
  ]) {
    const {outputFiles: [file]} = await build({stdin: {contents: source}, write: false})
    assert.equal(file.text, text)
    assert.equal(file.hash, hash)
    file.contents.fill(0)
    assert.equal(file.hash, hash)
  }
})

test('the virtual entry hash is captured before onEnd can edit contents', async () => {
  let initial
  const {outputFiles: [file]} = await build({
    entryPoints: ['entry.js'], bundle: false, write: false,
    plugins: [{
      name: 'fixture',
      setup(api) {
        api.onResolve({filter: /^entry\.js$/}, () => ({path: 'app.js', namespace: 'virtual'}))
        api.onLoad({filter: /.*/, namespace: 'virtual'}, () => ({contents: 'console.log(42)'}))
        api.onEnd(({outputFiles}) => {
          const output = outputFiles[0]
          assert.equal(output.text, 'console.log(42);\n')
          initial = output.hash
          output.contents[0] = 67
        })
      },
    }],
  })
  assert.equal(initial, 'cjhixTvTQCs')
  assert.equal(file.contents[0], 67)
  assert.equal(file.hash, 'cjhixTvTQCs')
  file.contents = new Uint8Array()
  assert.equal(file.hash, 'cjhixTvTQCs')
})
