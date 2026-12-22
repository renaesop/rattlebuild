import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'
function bundle(entry,others={},options={}){
  return buildSync({files:{'start.js':entry,...others},entryPoints:['start.js'],format:'esm',write:false,bundle:true,...options}).outputFiles[0].text
}
const load=text=>import('data:text/javascript,'+encodeURIComponent(text))

test('discard only unobserved namespace self re-exports',async()=>{
  for(const source of ['export * as ns from "./a"','import * as ns from "./a";export {ns}']){
    const files={'a.js':'export const n=7;'+source}
    assert.equal(bundle('export {n} from "./a"',files),'// a.js\nvar n = 7;\nexport {\n  n\n};\n')
    const active=await load(bundle('export {ns} from "./a"',files))
    assert.equal(active.ns.n,7)
    assert.equal(active.ns.ns,active.ns)
  }
})

test('multiple primitive declarations preserve two live aliases across re-export diamonds',async()=>{
  const text=bundle('export * from "./left"; export * from "./right"',{
    'left.js':'export * from "./both"','right.js':'export {a} from "./both"','both.js':'export let a=1,b=2',
  })
  assert.equal(text,'// both.js\nvar a = 1;\nvar b = 2;\nexport {\n  a,\n  b\n};\n')
  const api=await load(text)
  assert.deepEqual([api.a,api.b],[1,2])
  await assert.rejects(load(bundle('export const a=read(),b=1;function read(){return b}')),ReferenceError)
  const src='export const a=1,b=2;export function change(){b++}'
  assert.throws(()=>bundle(src),/Cannot assign to "b" because it is a constant/)
  const immutable=await load(transformSync(src).code)
  assert.throws(()=>immutable.change(),TypeError)
})

test('a namespace read can share a lexical binding without renaming property keys or inner parameters',async()=>{
  const deps={'a.js':'export let n=7;export function up(){n++}'}
  const text=bundle('import * as ns from "./a";let n=9;show(ns.n,n)',deps)
  assert.equal(text,'// a.js\nvar n = 7;\n\n// start.js\nvar n2 = 9;\nshow(n, n2);\n')
  const api=await load(bundle('import * as ns from "./a";let n=9;export function values(){return [ns.n,{n},((n)=>n)(2)]}export {up} from "./a"',deps))
  api.up()
  assert.deepEqual(api.values(),[8,{n:9},2])
})

test('a namespace used as a receiver, tag, computed base or value keeps its identity',async()=>{
  const deps={'a.js':'export function read(){return this}export const n=2'}
  const api=await load(bundle('import * as ns from "./a"; export function get(key){return [ns.read(),(ns.read)(),ns.read'+
    '\x60\x60'+',ns[key],ns]}',deps))
  const [call,wrapped,tag,n,ns]=api.get('n')
  assert.equal(n,2)
  assert.equal(call,ns)
  assert.equal(wrapped,ns)
  assert.equal(tag,ns)
})

test('shared-scope collisions keep each module local and retain shorthand property names',async()=>{
  const files={'a.js':'export let item=1','b.js':'export let item=2'}
  const text=bundle('import {item as a} from "./a";import {item as b} from "./b";send(a,b)',files)
  assert.equal(text,'// a.js\nvar item = 1;\n\n// b.js\nvar item2 = 2;\n\n// start.js\nsend(item, item2);\n')
  const api=await load(bundle('import {item as a} from "./a";import {item as b} from "./b";const item=3;export function get(){return [a,b,{item}]}',files))
  assert.deepEqual(api.get(),[1,2,{item:3}])
})

test('pruned declarations do not reserve a name against earlier or later live symbols',()=>{
  assert.equal(bundle('import * as ns from "./a";let n=3;record(n)',{'a.js':'export let n=4'}),
    '// start.js\nvar n = 3;\nrecord(n);\n')
  assert.equal(bundle('export {x} from "./bar"',{'bar.js':'export * from "./a";export let x=1','a.js':'export let x=2'}),
    '// bar.js\nvar x = 1;\nexport {\n  x\n};\n')
})

test('namespace writes, deletion and a shadowed target do not become writes or reads of a local',async()=>{
  const deps={'a.js':'export let n=7'}
  for(const action of ['ns.n = 9','delete ns.n','++ns.n']){
    const direct='import * as ns from "./a"; export function act(){'+action+'} export function read(n){return ns.n}'
    assert.throws(()=>bundle(direct,deps),/Cannot assign to import "n"/)
    assert.deepEqual(transformSync(direct).warnings,[])
    // An alias still refers to the same namespace at run time.
    const api=await load(bundle('import * as view from "./a"; const ns=view; export function act(){'+action+'} export function read(n){return ns.n}',deps))
    assert.throws(()=>api.act(),TypeError)
    assert.equal(api.read(9),7)
  }
})

test('ES5 namespace helpers bind the intrinsic outside a module that shadows Object',()=>{
  const code=bundle('export * as api from "./dep";export {a} from "./c"',{
    'dep.js':'var Object=4;export var n=Object+3','c.js':'exports.a=3',
  },{target:'es5',format:'cjs'})
  const result=Function('module',code+';return module.exports')({exports:{}})
  assert.equal(result.api.n,7)
  assert.equal(result.a,3)
  assert.equal(result.__esModule,true)
  assert.equal(Object.isExtensible(result.api),false)
  assert.equal(code.includes('=>'),false)
  assert.equal(code.includes('const'),false)
})
