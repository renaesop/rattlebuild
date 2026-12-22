import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

function link(files,options={}) {
  return buildSync({entryPoints:['app.js'],files,bundle:true,write:false,format:'esm',...options}).outputFiles[0].text
}
let id=0
const load=async text=>import('data:text/javascript,'+encodeURIComponent(text)+'#'+ ++id)

test('static named imports share a lexical binding and omit the loader',()=>{
  const text=link({'app.js':'import {answer} from "./dep";console.log(answer())',
    'dep.js':'export function answer(){return 42} export const extra=1'})
  assert.equal(text,'// dep.js\nfunction answer() {\n  return 42;\n}\n\n// app.js\nconsole.log(answer());\n')
})

test('a chain of re-exports only retains the selected defining declaration',async()=>{
  const text=link({'app.js':'export {middle as result} from "./mid"',
    'mid.js':'export {final as middle} from "./lib"',
    'lib.js':'export const final=27; export function unused(){return "never"}'})
  assert.equal(text,'// lib.js\nvar final = 27;\nexport {\n  final as result\n};\n')
  assert.equal((await load(text)).result,27)
})

test('unused namespace bindings do not retain private declarations',()=>{
  const text=link({'app.js':'import * as ns from "./lib"; let n=5;console.log(n)','lib.js':'export const n=42'})
  assert.equal(text,'// app.js\nvar n = 5;\nconsole.log(n);\n')
  const all=link({'app.js':'import {n} from "./lib"; console.log(5)','lib.js':'export const n=42'},{treeShaking:false})
  assert.match(all,/n = 42/)
})

for (const minify of [false,true]){
  test('aliases stay live through closures, shorthand properties and receivers '+minify,async()=>{
    const files={
      'app.js':'import {value as x,inc as grow,method as f} from "./lib";export function read(){return {x}} export function call(){return f()}export {grow,x as current}',
      'lib.js':'export let value=2;export function inc(){value++} export function method(){return this}',
    }
    const text=link(files,{minify})
    assert.doesNotMatch(text,/__rb\d+_/)
    const exports=await load(text)
    assert.deepEqual(exports.read(),{x:2})
    exports.grow()
    assert.deepEqual(exports.read(),{x:3})
    assert.equal(exports.current,3)
    assert.equal(exports.call(),undefined)
  })

  test('shared imports execute once, before importers, even with multiple re-export paths '+minify,async()=>{
    const text=link({
      'app.js':'import {read} from "./left";import "./right";export const order=read()',
      'left.js':'import {events} from "./state";events.push(2);export function read(){return events.slice()}',
      'right.js':'import {events} from "./state";events.push(3)',
      'state.js':'export const events=[1]',
    },{minify})
    assert.deepEqual((await load(text)).order,[1,2,3])
  })

  test('a global in one file cannot be captured by another module or a nested parameter '+minify,async()=>{
    const text=link({'app.js':'import {value as x,read} from "./dep";const Math=4;export function test(value){return [x,read(),Math,value]}',
      'dep.js':'export const value=9;export function read(){return Math.floor(1.5)}'},{minify})
    assert.deepEqual((await load(text)).test(2),[9,1,4,2])
    const shadow=link({'app.js':'import {n as x} from "./dep";export function read(n){return [x,n]}',
      'dep.js':'export const n=5'},{minify})
    assert.deepEqual((await load(shadow)).read(7),[5,7])
  })

  test('aliased shorthand preserves a __proto__ data property and local shadows '+minify,async()=>{
    const text=link({'app.js':'import {n as __proto__} from "./dep";export function read(){return {__proto__}} export const local=(__proto__)=>__proto__',
      'dep.js':'export let n=1'},{minify})
    const m=await load(text)
    const record=m.read()
    assert.deepEqual(Object.keys(record),['__proto__'])
    assert.equal(Object.getPrototypeOf(record),Object.prototype)
    assert.equal(record.__proto__,1)
    assert.equal(m.local(42),42)
    if(minify) assert.doesNotMatch(text,/;;/)
  })

  test('TDZ, const writes and side effects survive scope merging '+minify,async()=>{
    for(const dep of ['export let n=n','export const n=read();function read(){return n}',
      'read();export let n=6;function read(){return n}']){
      const text=link({'app.js':'import {n} from "./dep";export const value=n','dep.js':dep},{minify})
      await assert.rejects(load(text),ReferenceError)
    }
    const dep='export const n=7;export function write(){n=9}'
    assert.throws(()=>link({'app.js':'import {n,write} from "./dep";export {n,write}',
      'dep.js':dep},{minify}),/dep\.js:1:41: ERROR: Cannot assign to "n" because it is a constant/)
    if(minify) assert.throws(()=>transformSync(dep,{format:'esm',minify:true}),
      /Cannot assign to "n" because it is a constant/)
    const result=transformSync(dep,{format:'esm',minifyWhitespace:minify,minifyIdentifiers:minify})
    assert.deepEqual(result.warnings.map(w=>w.id),['assign-to-constant'])
    const m=await load(result.code)
    assert.throws(m.write,TypeError)
    assert.equal(m.n,7)
  })
}
