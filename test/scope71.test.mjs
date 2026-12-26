import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

function emit(entry,files={},extra={},build=buildSync) {
  return build({entryPoints:['entry.js'],files:{'entry.js':entry,...files},bundle:true,
    format:'esm',write:false,...extra}).outputFiles[0].text
}
const load=text=>import('data:text/javascript,'+encodeURIComponent(text))

test('named back edges through relays share the defining binding',async()=>{
  const files={
    'a.js':'export {read,inc} from "./relay";export let number=40;export let hidden=91',
    'relay.js':'export {read,inc} from "./b"',
    'b.js':'import {number} from "./a";export function read(){return number};export function inc(){return number+2}'
  }
  const code=emit('import {inc,read} from "./a";export const pair=[read(),inc()]',files)
  assert.doesNotMatch(code,/__rb\d+_|hidden/)
  assert.deepEqual((await load(code)).pair,[40,42])
  files['b.js']='import {number} from "./a";export function read(){return number};export function inc(){return number+2}; read()'
  assert.equal((await load(emit('import {inc} from "./a";export default inc()',files))).default,42)
})

test('cyclic imports never copy constants into early reads or lose live updates',async()=>{
  for(const minify of [false,true]) {
    const files={'dep.js':'import {value} from "./entry";export function get(){return value}'}
    const main='import {get} from "./dep";export let value=1;export function next(){value++;return get()}'
    const api=await load(emit(main,files,{minify}))
    assert.deepEqual([api.next(),api.next(),api.value],[2,3,3])
    const early={'dep.js':'import {value} from "./entry";export const copy=value'}
    const result=await load(emit('export {copy} from "./dep"; export const value=7',early,{minify}))
    assert.deepEqual([result.copy,result.value],[undefined,7])
  }
})

test('namespace constructors and simple heritage use direct bindings without retaining unused subclasses',async()=>{
  const files={
    'base.js':'export class Root {}',
    'types.js':'import * as base from "./base";export class Item extends base.Root {};export class Unused extends base.Root {}'
  }
  const code=emit('import * as types from "./types";export const item=new types.Item()',files)
  assert.match(code,/new Item\(\)/)
  assert.match(code,/class extends Root/)
  assert.doesNotMatch(code,/Unused|__namespace/)
  const {item}=await load(code)
  assert.equal(Object.getPrototypeOf(Object.getPrototypeOf(item)).constructor.name,'Root')
})

test('heritage still evaluates invalid bases, static bodies and receiver-sensitive calls',async()=>{
  const files={'base.js':'export const Empty=1'}
  await assert.rejects(load(emit('import * as ns from "./base";class Never extends ns.Empty {}',files)),TypeError)
  files['base.js']='export class Base {};export function receiver(){return this.Base}'
  const src='import * as ns from "./base";export let count=0;class Side extends ns.Base {static {count++}};export const same=ns.receiver()===ns.Base'
  const api=await load(emit(src,files))
  assert.deepEqual([api.count,api.same],[1,true])
})

test('a mixed Node entry reads the host exports and independent namespace views',()=>{
  const code=emit('import * as left from "./one/lib";import * as right from "./two/lib";send(exports,module.exports,left,right)',
    {'one/lib.js':'export let left=1','two/lib.js':'export let right=2'},{platform:'node',format:'cjs'})
  assert.match(code,/send\(exports, module\.exports, lib_exports, lib_exports2\)/)
  const original={},host={exports:original}
  let result
  Function('module','exports','send',code)(host,original,(...xs)=>result=xs)
  assert.equal(result[0],original)
  assert.equal(result[1],original)
  assert.deepEqual([result[2].left,result[3].right],[1,2])
  assert.equal(Reflect.set(result[2],'left',4),false)
})

test('the internal printer leaves synthesized strict guards to the executable wrapper',()=>{
  const opts={format:'cjs'}
  const source='import * as own from "./entry";export const n=1;send(own)'
  assert.equal(emit(source,{},opts,printBundle),'// entry.js\nvar entry_exports = {};\n__export(entry_exports, {\n  n: () => n\n});\nmodule.exports = __toCommonJS(entry_exports);\nvar n = 1;\nsend(entry_exports);\n')
  assert.match(emit('"use strict";'+source,{},opts,printBundle),/^"use strict";/)
  const module={exports:{}}
  Function('module',emit('export function set(o){o.n=3}',{},opts))(module)
  assert.throws(()=>module.exports.set(Object.freeze({})),TypeError)
})

test('an ESM facade reads repeated CommonJS imports from one initialized factory',async()=>{
  const code=emit('export {answer,answer as copy} from "./leaf"',{
    'leaf.js':'exports.answer={value:42}'
  })
  assert.match(code,/var import_leaf = __toESM\(require_leaf\(\)\);/)
  assert.equal(code.match(/require_leaf\(\)/g)?.length,1)
  const api=await load(code)
  assert.deepEqual(api.answer,{value:42})
  assert.equal(api.copy,api.answer)
})

test('a required ESM entry exposes one host facade throughout initialization',()=>{
  const opts={format:'cjs'}
  const code=emit('export let n=7;send(require("./entry"),require("./entry")); n++',{},opts)
  assert.match(code,/var init_entry = __esm\(/)
  const module={exports:{}}
  let saved
  Function('module','send',code)(module,(a,b)=>{
    assert.equal(a,b)
    assert.equal(a,module.exports)
    assert.equal(a.n,7)
    saved=a
  })
  assert.equal(saved.n,8)
  const early=emit('send(require("./entry").n);export const n=2',{},opts)
  assert.throws(()=>Function('module','send',early)({exports:{}},()=>{}),ReferenceError)
})

test('a destructured require does not capture a hoisted export or bypass its lexical initialization',()=>{
  const files={'dep.js':'export function f(){return 17}'}
  const text=emit('const {f}=require("./dep");send(f())',files)
  assert.match(text,/const \{ f: f2 \} = \(init_dep\(\),/)
  const seen=[]
  Function('send',text)(v=>seen.push(v))
  assert.deepEqual(seen,[17])
  const early=emit('send(f());const {f}=require("./dep")',files)
  assert.match(early,/send\(f2\(\)\)/)
  assert.throws(()=>Function('send',early)(()=>{}),ReferenceError)
})

test('a namespace read through a package relay only retains needed side-effect-free factories',async()=>{
  const files={
    'node_modules/lib/package.json':'{"sideEffects":false}',
    'node_modules/lib/index.js':'export {default as keep} from "./a";export {default as extra} from "./b"',
    'node_modules/lib/a.js':'module.exports={n:1}',
    'node_modules/lib/b.js':'throw Error("evaluated unused factory")'
  }
  const src='import * as api from "lib";export const values=[api.keep,api.keep]'
  const code=emit(src,files)
  assert.doesNotMatch(code,/unused factory/)
  const {values}=await load(code)
  assert.equal(values[0].n,1)
  assert.equal(values[0],values[1])
  await assert.rejects(load(emit(src,files,{ignoreAnnotations:true})),/evaluated unused factory/)
  delete files['node_modules/lib/package.json']
  await assert.rejects(load(emit(src,files)),/evaluated unused factory/)
})

test('constructor arguments preserve method receivers and class-only pruning respects reassignments',async()=>{
  const base={'mod.js':'export class C {constructor(n){this.n=n}};export const count=9;export function select(){return this.C}'}
  const source='import * as ns from "./mod";export const v=new (ns.select())(ns.count)'
  assert.equal((await load(emit(source,base))).v.n,9)
  base['mod.js']='export class C {}; C=1'
  await assert.rejects(load(emit('import * as ns from "./mod";class Unused extends ns.C {}',base)),TypeError)
  const other={'mod.js':'export class C {}'}
  const api=await load(emit('import {C} from "./mod";export class self extends C {}',other))
  assert.equal(new api.self().constructor,api.self)
})

test('forwarded CommonJS getters stay lazy across namespace reads',async()=>{
  const files={
    'lib.js':'let n=0;Object.defineProperty(exports,"x",{get(){return ++n}})',
    'relay.js':'export {x as next} from "./lib"'
  }
  const code=emit('import * as api from "./relay";export function pair(){return [api.next,api.next]}',files)
  const api=await load(code)
  assert.deepEqual(api.pair(),[1,2])
  assert.deepEqual(api.pair(),[3,4])
})
