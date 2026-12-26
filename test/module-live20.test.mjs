import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(files,options) {
  const result=buildSync({bundle:true,files,entryPoints:['app.js'],write:false,format:'cjs',...options})
  const mod={exports:{}}
  Function('module','exports',result.outputFiles[0].text)(mod,mod.exports)
  return mod.exports
}

for(const minify of [false,true]) {
  test('a cycle reads hoisted exports before either module finishes, minify '+minify,()=>{
    const api=bundle({
      'app.js':'import {value} from "./dep"; export function make(){return 17} export const answer=value+1',
      'dep.js':'import {make} from "./app"; export const value=make()',
    },{minify})
    assert.equal(api.answer,18)
  })

  test('self imports share a live namespace with dynamic imports, minify '+minify,async()=>{
    const files={'app.js':'import * as ns from "./app"; export let count=4; export default 9; export function inc(){count++} export const read=()=>[ns.count,ns.default];export const same=async()=>ns===await import("./app")'}
    const result=buildSync({bundle:true,files,entryPoints:['app.js'],format:'esm',write:false,minify})
    const api=await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))
    assert.deepEqual(api.read(),[4,9])
    api.inc()
    assert.deepEqual(api.read(),[5,9])
    assert.equal(await api.same(),true)
  })

  test('mutable imports, shorthand, own call receiver and shadowing, minify '+minify,()=>{
    const api=bundle({
      'app.js':'import {count,inc} from "./dep";export function read(){return {count}} export function local(count){return {count}} export function step(){return inc()}',
      'dep.js':'export let count=0;export function inc(){count++;return this}',
    },{minify})
    assert.deepEqual(api.read(),{count:0})
    assert.equal(api.step(),undefined)
    assert.deepEqual(api.read(),{count:1})
    assert.deepEqual(api.local(11),{count:11})
  })

  test('bundled cyclic reads see undefined before initialization, minify '+minify,()=>{
    const api=bundle({
      'app.js':'import {value} from "./dep"; export const x=value+1',
      'dep.js':'import {x} from "./app";export const value=x',
    },{minify})
    assert.ok(Number.isNaN(api.x))
  })
}

for(const minify of [false,true]) {
  test('direct eval sees the imported value, minify '+minify,()=>{
    for(const read of ["eval('x')","(eval)('x')"]) {
      const api=bundle({'app.js':'import {x} from "./dep";export const result='+read,'dep.js':'export const x=4'},{minify})
      assert.equal(api.result,4)
    }
  })
  test('shorthand __proto__ stays a data property, minify '+minify,()=>{
    const api=bundle({'app.js':'import {x as __proto__} from "./dep";export const value={__proto__}','dep.js':'export const x=4'},{minify})
    assert.equal(Object.getPrototypeOf(api.value),Object.prototype)
    assert.equal(Object.hasOwn(api.value,'__proto__'),true)
    assert.equal(api.value.__proto__,4)
  })
  test('an external dependency loads outside the local require binding, minify '+minify,()=>{
    for(const source of ['import "ext";const require=0;export const value=42',
      'import {x} from "ext";const require=0;export const value=x']){
      const opts={bundle:true,files:{'app.js':source},entryPoints:['app.js'],external:['ext'],format:'cjs',write:false,minify}
      const mod={exports:{}}
      const calls=[]
      Function('module','require',buildSync(opts).outputFiles[0].text)(mod,name=>{calls.push(name);return {x:42}})
      assert.equal(mod.exports.value,42)
      assert.deepEqual(calls,['ext'])
    }
  })
}

test('re-exports and default arguments observe mutations across calls',()=>{
  const api=bundle({
    'app.js':'import {x,inc} from "./dep";export {x as saved};export function read({foo=x}={}){inc();return foo}',
    'dep.js':'export let x=4;export function inc(){x++}',
  })
  assert.equal(api.read(),4)
  assert.equal(api.read(),5)
  assert.equal(api.saved,6)
})

test('a local require declaration cannot suppress a side-effect import',()=>{
  const opts={bundle:true,files:{'app.js':'import "ext"; function require(){throw new Error("local")} export const value=42'},
    entryPoints:['app.js'],external:['ext'],format:'cjs',write:false}
  const calls=[]
  const mod={exports:{}}
  Function('module','require',buildSync(opts).outputFiles[0].text)(mod,name=>calls.push(name))
  assert.equal(mod.exports.value,42)
  assert.deepEqual(calls,['ext'])
})

for(const target of ['es5','es2015'])for(const minify of [false,true]){
  test('a CommonJS self import takes its namespace keys before execution, '+target+' minify '+minify,()=>{
    for(const init of ['exports.item=7','module.exports={item:7}']) {
      const api=bundle({'app.js':init+'; import * as before from "./app";module.exports.observed=before.item'}, {target,minify})
      assert.equal(api.item,7)
      assert.equal(api.observed,undefined)
    }
  })
}
