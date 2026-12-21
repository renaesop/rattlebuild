import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform,transformSync,build} from '../index.mjs'

test('CSS syntax warnings point at the whitespace and can be promoted to errors',()=>{
  const result=transformSync('. {}',{loader:'css'})
  assert.equal(result.warnings[0].id,'css-syntax-error')
  assert.equal(result.warnings[0].location.column,1)
  assert.equal(result.warnings[0].location.length,1)
  assert.throws(()=>transformSync('. {}',{loader:'css',logOverride:{'css-syntax-error':'error'}}),err=>{
    assert.equal(err.message,'Transform failed with 1 error:\n<stdin>:1:1: ERROR: Expected identifier but found whitespace')
    assert.equal(err.errors[0].location.lineText,'. {}')
    assert.deepEqual(err.warnings,[])
    return true
  })
})

test('log overrides apply only to matching warnings and cannot suppress fatal errors',async()=>{
  const opts={loader:'css',logOverride:{'unsupported-css-property':'silent'}}
  const task=transform('a { colr: red',opts)
  opts.logOverride['unsupported-css-property']='error'
  assert.deepEqual((await task).warnings.map(x=>x.id),['css-syntax-error'])
  await assert.rejects(transform('a{colr:red}',opts),error=>{
    assert.equal(error.errors[0].location.suggestion,'color')
    assert.equal(error.errors[0].notes[0].text,'Did you mean "color" instead?')
    return true
  })
  await assert.rejects(transform('a{/*',{loader:'css',logOverride:{'css-syntax-error':'silent'}}),/multi-line comment/)
  await assert.rejects(build({entryPoints:['app.css'],files:{'app.css':'a{colr:blue}'},logOverride:opts.logOverride}),
    /Build failed with 1 error:\napp.css:1:2: ERROR:/)
  await assert.rejects(transform('',{logOverride:{bigint:'unknown'}}),/logOverride/)
  assert.deepEqual((await transform('42n',{target:'es2019',logOverride:{bigint:'silent'}})).warnings,[])
})
