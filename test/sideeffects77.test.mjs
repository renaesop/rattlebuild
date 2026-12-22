import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(source,opts={},extra={}) {
  return buildSync({files:{'app.js':source,'node_modules/leaf/package.json':'{"sideEffects":false}',
    'node_modules/leaf/index.js':'record("leaf");export const x=1',...extra},
    entryPoints:['app.js'],bundle:true,write:false,format:'esm',...opts})
}

test('a bare import points to its quoted source and the sideEffects key',()=>{
  const r=bundle('import /* ignored */ "leaf";record("entry")')
  assert.equal(r.warnings.length,1)
  const w=r.warnings[0]
  assert.equal(w.id,'ignored-bare-import')
  assert.equal(w.text,'Ignoring this import because "node_modules/leaf/index.js" was marked as having no side effects')
  assert.equal(w.location.file,'app.js')
  assert.equal(w.location.column,21)
  assert.equal(w.location.length,6)
  assert.equal(w.notes[0].text,'"sideEffects" is false in the enclosing "package.json" file:')
  assert.equal(w.notes[0].location.file,'node_modules/leaf/package.json')
  assert.equal(w.notes[0].location.column,1)
  assert.equal(w.notes[0].location.length,13)
  const rows=[]
  Function('record',r.outputFiles[0].text)(x=>rows.push(x))
  assert.deepEqual(rows,['entry'])
})

test('a retained require executes once regardless of the dropped bare import',()=>{
  const r=bundle('import "leaf";require("leaf");record("entry")',{format:'cjs'})
  assert.equal(r.warnings.length,1)
  const calls=[]
  Function('record','module',r.outputFiles[0].text)(x=>calls.push(x),{exports:{}})
  assert.deepEqual(calls,['leaf','entry'])
})

test('array exclusions, warning overrides and ignoreAnnotations',()=>{
  const files={'node_modules/leaf/package.json':'{"sideEffects":["./other.js"]}'}
  const src='import "leaf";record(2)'
  const r=bundle(src,{},files)
  assert.equal(r.warnings[0].notes[0].text,'It was excluded from the "sideEffects" array in the enclosing "package.json" file:')
  assert.equal(bundle(src,{logOverride:{'ignored-bare-import':'silent'}},files).warnings.length,0)
  assert.throws(()=>bundle(src,{logOverride:{'ignored-bare-import':'error'}},files),e=>e.errors[0].id==='ignored-bare-import')
  const ignored=bundle(src,{ignoreAnnotations:true},files)
  assert.equal(ignored.warnings.length,0)
  const calls=[]
  Function('record',ignored.outputFiles[0].text)(x=>calls.push(x))
  assert.deepEqual(calls,['leaf',2])
})

test('no package warning for empty bindings, declarations, nested dependency code, or external modules',()=>{
  for(const source of ['import {} from "leaf"','export {} from "leaf"','import {x} from "leaf"','export * from "leaf"'])
    assert.equal(bundle(source).warnings.length,0)
  assert.equal(bundle('import "leaf"',{external:['leaf']}).warnings.length,0)
  assert.equal(bundle('import "middle"',{}, {'node_modules/middle/index.js':'import "leaf"'}).warnings.length,0)
  assert.equal(bundle('import "leaf"',{}, {'node_modules/leaf/index.js':''}).warnings.length,0)
  assert.equal(bundle('import "leaf"',{}, {'node_modules/leaf/package.json':'{"main":"index.d.ts","sideEffects":false}',
    'node_modules/leaf/index.d.ts':'export type Mode = "one"'}).warnings.length,0)
})
