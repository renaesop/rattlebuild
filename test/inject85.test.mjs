import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

const emit=(provider,entries,options={})=>buildSync({
  files:{...entries,'provider.js':provider,'forward.js':'export {"svc.read"} from "remote"'},
  entryPoints:Object.keys(entries),bundle:true,format:'cjs',outdir:'out',write:false,
  inject:['./provider.js','./forward.js'],external:['remote'],...options,
}).outputFiles

function run(code) {
  const calls=[]
  let value=40
  const record=(...args)=>{calls.push(args);return args[0]}
  const load=name=>{
    calls.push([name])
    return {get ['svc.read'](){
      calls.push(['read'])
      return function(){'use strict';assert.equal(this,undefined);return ++value}
    }}
  }
  Function('record','require',code)(record,load)
  return calls
}

test('bundled providers drop shadowed pure declarations and keep effect order and live external reads',()=>{
  const provider='export let live=4; export let skip=/* @__PURE__ */ record("unused"); export let side=record("retained")'
  const entries={'main.js':'let skip=1; record(live,skip,svc.read(),svc.read())'}
  const events=[['retained'],['remote'],['read'],['read'],[4,1,41,42]]
  for(const opts of [{},{minify:true}]) {
    const code=emit(provider,entries,opts)[0].text
    assert.deepEqual(run(code),events)
    assert.doesNotMatch(code,/unused/)
  }
  for(const opts of [{treeShaking:false},{ignoreAnnotations:true}]) {
    assert.deepEqual(run(emit(provider,entries,opts)[0].text),[['unused'],...events])
  }
})

test('each entry selects its own provider roots, including local names behind dotted exports',()=>{
  const provider=`const left=/* @__PURE__ */ record(3)
    const right=/* @__PURE__ */ record(7)
    export {left as "local.x",right as "local.y"}`
  for(const entries of [
    {'first.js':'record(local.x,svc.read())','second.js':'record(local.y,svc.read())'},
    {'second.js':'record(local.y,svc.read())','first.js':'record(local.x,svc.read())'},
  ]) {
    const files=emit(provider,entries)
    assert.deepEqual(run(files.find(f=>f.path.endsWith('/first.js')).text),[[3],['remote'],['read'],[3,41]])
    assert.deepEqual(run(files.find(f=>f.path.endsWith('/second.js')).text),[[7],['remote'],['read'],[7,41]])
  }
})

test('an injected provider preserves throws and bindings observed by direct eval',()=>{
  const entries={'main.js':'record(svc.read())'}
  const throwing='export let unused=/* @__PURE__ */ record(fail()); function fail(){throw Error("provider")}'
  assert.throws(()=>run(emit(throwing,entries)[0].text),/provider/)
  assert.deepEqual(run(emit('export let token=23; record(eval("token"))',entries)[0].text),
    [[23],['remote'],['read'],[41]])
  assert.throws(()=>emit('export let item=1',{'main.js':'item++'}),/Cannot assign to "item"/)
})
