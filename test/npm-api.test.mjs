import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as api from '../index.mjs'

test('initialize and stop expose the same lifecycle through named and default exports', async t => {
  t.after(() => api.stop())
  assert.equal(api.default.initialize,api.initialize)
  assert.equal(api.default.stop,api.stop)
  const ready=api.initialize({worker:false})
  assert.ok(ready instanceof Promise)
  assert.throws(()=>api.initialize({}),/Cannot call "initialize" more than once/)
  assert.equal(await ready,undefined)
  assert.equal(api.transformSync('1+2').code,'1 + 2;\n')
  const done=api.stop()
  assert.ok(done instanceof Promise)
  await api.initialize()
  assert.equal(await done,undefined)
  await api.stop()
  await api.stop()
  assert.equal((await api.transform('x')).code,'x;\n')
})

test('Node initialization validates options before loading and rejects alternate modules', async t => {
  t.after(() => api.stop())
  for (const [options,message] of [
    [{wasmURL:1},'"wasmURL" must be a string or a URL'],
    [{wasmModule:{}},'"wasmModule" must be a WebAssembly.Module'],
    [{worker:0},'"worker" must be a boolean'],
    [{foo:false},'Invalid option in initialize() call: "foo"'],
    [{wasmURL:new URL('file:///not-a-compiler')},'The "wasmURL" option only works in the browser'],
    [{wasmModule:new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0))},'The "wasmModule" option only works in the browser'],
    [{worker:true},'The "worker" option only works in the browser'],
  ]) assert.throws(()=>api.initialize(options),{message})
  await api.initialize({})
})
