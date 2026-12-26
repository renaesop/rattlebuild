import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

const opts={entryPoints:['start.js'],format:'esm',bundle:true,write:false}
const emit=(files,extra={})=>buildSync({...opts,files,...extra}).outputFiles[0].text
let serial=0
const open=code=>import('data:text/javascript,'+encodeURIComponent(code)+'#'+serial++)
const cjs=code=>Function('module',code+';return module.exports')({exports:{}})

const state='export var z=1; export function advance(){z++} export var a=2'
const files={
  'start.js':'import * as first from "./state";import {shared} from "./relay";export function read(){return [first,shared,first.z]}',
  'state.js':state,'relay.js':'export * as shared from "./state"'
}
function examine(ns){
  assert.equal(Object.getPrototypeOf(ns),null)
  assert.equal(Object.isExtensible(ns),false)
  assert.equal(Object.prototype.toString.call(ns),'[object Module]')
  assert.deepEqual(Object.keys(ns),['a','advance','z'])
  assert.deepEqual(Reflect.ownKeys(ns),['a','advance','z',Symbol.toStringTag])
  assert.deepEqual(Object.getOwnPropertyDescriptor(ns,Symbol.toStringTag),
    {value:'Module',writable:false,configurable:false,enumerable:false})
  assert.deepEqual(Object.getOwnPropertyDescriptor(ns,'z'),
    {value:1,writable:true,configurable:false,enumerable:true})
  assert.equal(Reflect.set(ns,'z',9),false)
  assert.equal(Reflect.deleteProperty(ns,'z'),false)
  assert.equal(Reflect.deleteProperty(ns,'missing'),true)
  assert.equal(Reflect.setPrototypeOf(ns,{}),false)
  assert.equal(Reflect.defineProperty(ns,'z',{value:1,writable:true}),true)
  assert.equal(Reflect.defineProperty(ns,'z',{value:9}),false)
  assert.equal(Reflect.defineProperty(ns,'z',{writable:false}),false)
  assert.equal(Reflect.defineProperty(ns,'z',{get:undefined}),false)
  assert.equal(Reflect.defineProperty(ns,'missing',{}),false)
  assert.equal(Reflect.defineProperty(ns,Symbol.toStringTag,{value:'Module'}),true)
  assert.equal(Reflect.defineProperty(ns,Symbol.toStringTag,{value:'Other'}),false)
  assert.equal(Object.isSealed(ns),true)
  assert.equal(Object.isFrozen(ns),false)
  assert.throws(()=>Object.freeze(ns),TypeError)
  ns.advance()
  assert.equal(Object.getOwnPropertyDescriptor(ns,'z').value,2)
}

test('native control for namespace reflection and live descriptors',async()=>examine(await open(state)))
for(const target of ['es5','es2019','esnext'])for(const format of ['esm','cjs']){
  test('namespace reflection and identity via a relay, '+target+' '+format,async()=>{
    for(const minify of [false,true])for(const treeShaking of [false,true]){
      const code=emit(files,{target,format,minify,treeShaking})
      if(target==='es5')assert.doesNotMatch(code,/=>|\b(?:let|const)\b|get \[/)
      const api=format==='esm'?await open(code):cjs(code)
      const [first,shared,n]=api.read()
      assert.equal(n,1)
      assert.equal(first,shared)
      examine(first)
      // Module namespace [[Set]] also rejects writes with a different receiver.
      assert.equal(Reflect.set(first,'z',9,{}),false)
      assert.equal(api.read()[2],2)
    }
  })
}

test('link namespace initializers once and inline only plain reads',async()=>{
  const input={'start.js':'import * as lib from "./math";let n=4;record(lib,lib.n,n)',
    'math.js':'export const n=3'}
  const printed='// math.js\nvar math_exports = {};\n__export(math_exports, {\n  n: () => n\n});\nvar n = 3;\n\n// start.js\nvar n2 = 4;\nrecord(math_exports, n, n2);\n'
  assert.equal(printBundle({...opts,files:input}).outputFiles[0].text,printed)
  const code=emit(input)
  const rows=[]
  Function('record',code)((ns,a,b)=>rows.push([ns.n,a,b]))
  assert.deepEqual(rows,[[3,3,4]])
  assert.equal((code.match(/__export\(math_exports,/g)||[]).length,1)
})

test('star ambiguity drops only distinct bindings and nested self exports keep identity',async()=>{
  const api=await open(emit({
    'start.js':'export * as env from "./relay"; export * as state from "./values"',
    'relay.js':'export * from "./one";export * from "./two";export * as self from "./relay"',
    'one.js':'export * from "./values";export var conflict=1',
    'two.js':'export * from "./values";export var conflict=2',
    'values.js':'export var n=3;export function step(){n++}export default 9'
  }))
  assert.deepEqual(Object.keys(api.env),['n','self','step'])
  assert.equal(api.env.self,api.env)
  assert.equal(api.env.step,api.state.step)
  api.env.step()
  assert.equal(api.state.n,4)
  assert.equal(api.env.n,4)
  assert.equal('conflict' in api.env,false)
  assert.equal('default' in api.env,false)
})

test('own keys use UTF-16 order, including integer names, and SameValue preserves signed zero',async()=>{
  const input={'start.js':'export * as ns from "./data"',
    'data.js':'var x=-0,y=NaN;export {x as "2",y as "10",x as __proto__,y as constructor}'}
  const {ns}=await open(emit(input))
  assert.deepEqual(Reflect.ownKeys(ns),['10','2','__proto__','constructor',Symbol.toStringTag])
  assert.equal(ns.toString,undefined)
  assert.equal(Object.is(ns.__proto__,-0),true)
  assert.equal(Reflect.defineProperty(ns,'2',{value:0}),false)
  assert.equal(Reflect.defineProperty(ns,'10',{value:NaN}),true)
  assert.equal(Reflect.defineProperty(ns,'10',{enumerable:false}),false)
  assert.equal(Reflect.defineProperty(ns,'10',{configurable:true}),false)
})

test('a cycle can list names without reading a binding before initialization',async()=>{
  const input={'start.js':'export * as ns from "./state"',
    'state.js':'import {keys,shared} from "./loop";export let n=6;export {keys,shared}',
    'loop.js':'import * as shared from "./state";export {shared};export const keys=Reflect.ownKeys(shared)'}
  const {ns}=await open(emit(input))
  assert.equal(ns.shared,ns)
  assert.deepEqual(ns.keys,['keys','n','shared',Symbol.toStringTag])
  input['loop.js']='import * as shared from "./state";export {shared};export const keys=Object.getOwnPropertyDescriptor(shared,"n")'
  const early=(await open(emit(input))).ns
  assert.equal(early.keys.value,undefined)
  assert.equal(early.n,6)
})

test('a dynamic import, a static alias and a method share one namespace in wrapped bundles',async()=>{
  const input={'start.js':'import * as ns from "./state";export {ns};export function get(){return import("./state")}',
    'state.js':'var Proxy=1,Symbol=2,Object=3;export var n=Proxy+Symbol+Object;export function receiver(){return this}'}
  const api=await open(emit(input,{metafile:true}))
  const dyn=await api.get()
  assert.equal(api.ns,dyn)
  assert.equal(dyn.receiver(),dyn)
  assert.equal(dyn.n,6)
  assert.equal(Object.prototype.toString.call(dyn),'[object Module]')
  assert.equal(Object.getOwnPropertyDescriptor(dyn,'n').value,6)
})

test('without Proxy a non-extensible namespace still forwards reads and rejects writes',()=>{
  const code=emit(files,{format:'cjs',target:'es5'})
  const api=Function('Proxy','module',code+';return module.exports')(undefined,{exports:{}})
  const [ns,other]=api.read()
  assert.equal(ns,other)
  assert.equal(Object.getPrototypeOf(ns),null)
  ns.advance()
  assert.equal(ns.z,2)
  assert.equal(Reflect.set(ns,'z',5),false)
  assert.equal(Object.isExtensible(ns),false)
})

test('a member name on a named re-export cannot capture the local with the same spelling',async()=>{
  const input={'start.js':'import {shared} from "./relay"; let z=12; export function read(){return [shared,shared.z,z]}',
    'relay.js':files['relay.js'],'state.js':state}
  const code=emit(input)
  assert.match(code,/\bstate_exports\.z\b/)
  const api=await open(code)
  const [ns,n,local]=api.read()
  assert.deepEqual([n,local],[1,12])
  ns.advance()
  assert.deepEqual(api.read().slice(1),[2,12])
})

test('a private self import does not acquire the public CommonJS marker',async()=>{
  const api=cjs(emit({'start.js':'import * as self from "./start";export function get(){return self}export let n=2;export function inc(){n++}export function lazy(){return import("./start")}'},
    {format:'cjs',metafile:true}))
  assert.equal(api.__esModule,true)
  const self=api.get()
  assert.equal('__esModule' in self,false)
  assert.equal(self,await api.lazy())
  assert.equal(self.get(),self)
  assert.equal(Object.isExtensible(self),false)
  api.inc()
  assert.equal(api.n,3)
  assert.equal(self.n,3)
})

test('an explicit CommonJS self re-export is an alias of the public entry',async()=>{
  for(const declaration of ['export * as self from "./start"','import * as self from "./start";export {self}']){
    for(const extra of ['', 'export function lazy(){return import("./start")}']){
      const input={'start.js':declaration+'; export let n=1;export function step(){n++}'+extra}
      const api=cjs(emit(input,{format:'cjs'}))
      assert.equal(api.self,api)
      if(extra)assert.equal(await api.lazy(),api)
      api.self.step()
      assert.equal(api.n,2)
      assert.equal(api.__esModule,true)
      assert.equal(Object.keys(api).includes('__esModule'),false)
    }
  }
})

test('self reads after evaluation stay live and earlier reads retain the temporal dead zone',async()=>{
  const input={'start.js':'import * as self from "./start";export let n=2;export function inc(){self.step()} export function step(){n++}'}
  const api=await open(emit(input))
  api.inc()
  assert.equal(api.n,3)
  input['start.js']='import * as self from "./start";export let z=self.n;export let n=3'
  await assert.rejects(open(emit(input)),ReferenceError)
})

test('an ES5 module with a __proto__ export needs no computed property literal',()=>{
  const input={'start.js':'export * as api from "./state"','state.js':'export var __proto__=5'}
  const code=emit(input,{target:'es5',format:'cjs'})
  assert.doesNotMatch(code,/\["__proto__"\]\s*:/)
  assert.equal(cjs(code).api.__proto__,5)
})

test('static and dynamic imports across chunks expose one live data descriptor',async t=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs')
  const {join}=await import('node:path')
  const {tmpdir}=await import('node:os')
  const {pathToFileURL}=await import('node:url')
  const dir=mkdtempSync(join(tmpdir(),'ns-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files={'start.js':'import * as ns from "./state";export {ns};export function lazy(){return import("./state")}',
    'state.js':state}
  const result=buildSync({...opts,files,outdir:'out',splitting:true,outExtension:{'.js':'.mjs'}})
  for(const file of result.outputFiles)writeFileSync(join(dir,file.path.split('/').pop()),file.contents)
  const api=await import(pathToFileURL(join(dir,'start.mjs')))
  const ns=await api.lazy()
  assert.equal(api.ns,ns)
  examine(ns)
  assert.equal(api.ns.z,2)
})

test('a lowered default declaration and every namespace getter use the same allocated name',async()=>{
  const input={'start.js':'import * as store from "./state";import {shared} from "./relay";var state_default=1;export function read(){return [store.default,shared.default,state_default]}',
    'state.js':'export var n=3; export default 9',
    'relay.js':'export * as shared from "./state"'}
  for(const treeShaking of [true,false]){
    const api=await open(emit(input,{target:'es5',treeShaking}))
    assert.deepEqual(api.read(),[9,9,1])
  }
})

test('a require during cyclic evaluation copies names without reading an uninitialized ESM binding',()=>{
  for(const minify of [false,true]){
    const input={
      'start.js':'import * as other from "./other";export default {other, read:require("./reader").read}',
      'other.js':'import * as main from "./start";import * as reader from "./reader";export {main,reader}',
      'reader.js':'const saved=require("./start");export function read(){return saved.default}'
    }
    const api=cjs(emit(input,{format:'cjs',minify}))
    assert.equal(api.default.other.main.default,api.default)
    assert.equal(api.default.other.reader.read(),api.default)
    assert.equal(api.default.read(),api.default)
    input['reader.js']='const saved=require("./start").default;export function read(){return saved}'
    assert.equal(cjs(emit(input,{format:'cjs',minify})).default.read(),undefined)
  }
})
