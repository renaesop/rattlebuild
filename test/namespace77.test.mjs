import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

function compile(body,files={},extra={},emit=buildSync) {
  const sources={'main.js':'import * as box from "./box";'+body,
    'box.js':'export const value=7',...files}
  return emit({entryPoints:['main.js'],files:sources,format:'esm',bundle:true,write:false,...extra})
}
function run(result) {
  const rows=[]
  Function('record',result.outputFiles[0].text)((...row)=>rows.push(row))
  return rows
}

test('absent namespace values are undefined without retaining unused pure exports',()=>{
  const result=compile('record(box.unknown)')
  assert.equal(result.outputFiles[0].text,'// main.js\nrecord(void 0);\n')
  assert.deepEqual(run(result),[[undefined]])
  const relay=compile('record(box.unknown)',{'box.js':'export * from "./store"','store.js':'export const ok=2'})
  assert.equal(relay.outputFiles[0].text,'// main.js\nrecord(void 0);\n')
  assert.deepEqual(run(relay),[[undefined]])
})

test('escaping namespaces keep their reflection behavior and other live exports',()=>{
  const printed=compile('record(box,box.unknown)',{},{},printBundle)
  assert.equal(printed.outputFiles[0].text,'// box.js\nvar box_exports = {};\n__export(box_exports, {\n  value: () => value\n});\nvar value = 7;\n\n// main.js\nrecord(box_exports, void 0);\n')
  const [[ns,missing]]=run(compile('record(box,box.unknown)'))
  assert.equal(missing,undefined)
  assert.equal(Object.getPrototypeOf(ns),null)
  assert.equal(ns.value,7)
  assert.equal('unknown' in ns,false)
})

test('missing reads still evaluate dependencies and respect shadowed parameters',()=>{
  for(const minify of [false,true]) {
    const source='function f(box){return box.unknown}record(box.unknown,f({unknown:8}),box.value)'
    const input=compile(source,{'box.js':'record("init"); export const value=12'},{minify})
    assert.deepEqual(run(input),[['init'],[undefined,8,12]])
    const cjs=compile('record(box.unknown)',{'box.js':'exports.unknown=9'},{minify})
    assert.deepEqual(run(cjs),[[9]])
  }
})

test('missing constructors, calls and chained reads keep the original TypeError',()=>{
  for(const body of ['record(box.unknown.x)','new box.unknown()','box.unknown()','class A extends box.unknown {}record(A)']) {
    const result=compile(body)
    assert.throws(()=>run(result),TypeError)
  }
})

test('default and namespace clauses can use the same binding next to a missing property',()=>{
  const files={'box.js':'export default 17',
    'main.js':'import item,* as box from "./box";record(item,box.absent,box.default)'}
  const result=compile('',files)
  assert.equal(result.outputFiles[0].text,'// box.js\nvar box_default = 17;\n\n// main.js\nrecord(box_default, void 0, box_default);\n')
  assert.deepEqual(run(result),[[17,undefined,17]])
})

test('repeated projections never capture user text and inherited names do not exist',()=>{
  for(const minify of [false,true]) {
    const r=compile('record(box.none,box.none,box.constructor,box.toString,box.__proto__)',{},{minify})
    assert.deepEqual(run(r),[[undefined,undefined,undefined,undefined,undefined]])
    const u=compile('record("__rb_ns_3",box.none)',{},{minify})
    assert.deepEqual(run(u),[['__rb_ns_3',undefined]])
  }
})
