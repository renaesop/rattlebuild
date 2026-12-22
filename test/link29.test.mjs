import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

function bundle(main,format='esm',deps={},extra={}) {
  return buildSync({files:{'entry.js':main,...deps},entryPoints:['entry.js'],format,bundle:true,write:false,...extra}).outputFiles[0].text
}
function cjs(text) {
  const mod={exports:{}}
  Function('module','exports',text)(mod,mod.exports)
  return mod.exports
}
let seq=0
const load=text=>import('data:text/javascript,'+encodeURIComponent(text)+'#'+ ++seq)

test('standalone ESM exports are sorted and reflect the same live binding',async()=>{
  const text=bundle('"use strict";export let n=4;export {n as alias};export function inc(){n++}')
  assert.equal(text,'// entry.js\nvar n = 4;\nfunction inc() {\n  n++;\n}\nexport {\n  n as alias,\n  inc,\n  n\n};\n')
  const api=await load(text)
  api.inc()
  assert.deepEqual([api.n,api.alias],[5,5])
})

test('an IIFE keeps an explicit strict prologue and does not leak user bindings',()=>{
  assert.equal(bundle('"use strict";export let id=7','iife'),
    '"use strict";\n(() => {\n  // entry.js\n  var id = 7;\n})();\n')
  const text=bundle('export const local=123; record(local)','iife')
  const events=[]
  assert.equal(Function('record',text+'return typeof local')(v=>events.push(v)),'undefined')
  assert.deepEqual(events,[123])
  assert.equal(bundle('while(next());','iife',{}, {minifyWhitespace:true}),'(()=>{while(next());})();\n')
})

test('indirect imports and self re-export stars do not force wrappers',async()=>{
  const deps={'dep.js':'export let n=3;export function step(){n++};export * from "./dep"'}
  for(const minify of [false,true]){
    const text=bundle('export {n,step} from "./dep"','esm',deps,{minify})
    assert.doesNotMatch(text,/__rb\d+_/)
    const api=await load(text)
    api.step()
    assert.equal(api.n,4)
    const common=bundle('export {n,step} from "./dep"','cjs',deps,{minify})
    assert.doesNotMatch(common,/__rb\d+_/)
    const view=cjs(common)
    assert.deepEqual(Object.keys(view),['n','step'])
    assert.equal(view.__esModule,true)
    view.step()
    assert.equal(view.n,4)
  }
})

test('unused binding can widen around an effect while closures retain TDZ and const errors',async()=>{
  assert.equal(bundle('let result=read()'),'// entry.js\nvar result = read();\n')
  for(const code of ['export const n=read();function read(){return n}', 'f();export let n=1;function f(){return n}']){
    await assert.rejects(load(bundle(code)),ReferenceError)
    assert.throws(()=>cjs(bundle(code,'cjs')),ReferenceError)
  }
  const src='export const key=1; export function set(){key=2}'
  assert.throws(()=>bundle(src,'cjs'),/Cannot assign to "key" because it is a constant/)
  const api=cjs(transformSync(src,{format:'cjs'}).code)
  assert.throws(api.set,TypeError)
  assert.equal(api.key,1)
})

test('side effect dependencies are evaluated once, before the strict entry',()=>{
  const text=bundle('import "./a"; import "./b"; export const id=2; record(id)','iife',{
    'a.js':'import "./base"; record("a")','b.js':'import "./base"; record("b")','base.js':'record("base")'})
  assert.doesNotMatch(text,/__rb\d+_/)
  const events=[]
  Function('record',text)(x=>events.push(x))
  assert.deepEqual(events,['base','a','b',2])
})

test('external ESM imports stay native and retain a relative suffix',()=>{
  const text=bundle('import "./lib.js?raw";import d from "./lib.js?raw";import {q as v} from "./lib.js?raw";use(d,v)',
    'esm',{}, {external:['./lib.js?raw']})
  assert.equal(text,'// entry.js\nimport d from "./lib.js?raw";\nimport { q as v } from "./lib.js?raw";\nuse(d, v);\n')
})

test('a strict receiver, same-name locals and exported __proto__ remain observable',()=>{
  const deps={'dep.js':'export const local=1;export function read(){return this}'}
  for(const minify of [false,true]){
    const text=bundle('import {read,local as other} from "./dep";const local=3;export {local as __proto__};export function check(){return [read(),local,other]}','cjs',deps,{minify})
    const ns=cjs(text)
    assert.deepEqual(ns.check(),[undefined,3,1])
    assert.equal(ns.__proto__,3)
    assert.equal(Object.hasOwn(ns,'__proto__'),true)
    const src='export const own=this; export function get(){return this}'
    const mod=cjs(bundle(src,'cjs',{}, {minify}))
    assert.equal(mod.own,undefined)
    assert.equal((0,mod.get)(),undefined)
  }
})

test('an alias may resolve to the same target as a locally shadowed second import',async()=>{
  const source='import {n,n as alias} from "./dep"; export function read(n){return [n,alias]} export function other(){return n}'
  const deps={'dep.js':'export let n=1'}
  for(const minify of [true,false]){
    const mod=await load(bundle(source,'esm',deps,{minify}))
    assert.deepEqual(mod.read(7),[7,1])
    assert.equal(mod.other(),1)
    assert.deepEqual(cjs(bundle(source,'cjs',deps,{minify})).read(7),[7,1])
  }
})

test('adding a style only changes CSS when the script has no strict-sensitive operations',()=>{
  const css={'theme.css':''}
  for(const minify of [false,true]){
    const plain=bundle('paint()','iife',{}, {minify,outdir:"out"})
    assert.equal(bundle('import "./theme.css";paint()','iife',css,{minify,outdir:"out"}),plain)
    const strict=bundle('import "./theme.css";config.n+=1','iife',css,{minify,outdir:"out"})
    assert.throws(()=>Function('config',strict)(Object.freeze({n:1})),TypeError)
    const directive=bundle('"use strict";import "./theme.css";paint()','iife',css,{minify,outdir:"out"})
    assert.match(directive,/^"use strict";/)
  }
})

test('native external imports follow plugin side effects and the final reachable graph',async()=>{
  const {build}=await import('../index.mjs')
  const plugins=[{name:'packages',setup(api){
    api.onResolve({filter:/^external-/},args=>({path:args.path,external:true,sideEffects:args.path==='external-init'}))
  }}]
  const compile=async(contents,options={})=>(await build({stdin:{contents},bundle:true,write:false,
    plugins,format:'esm',...options})).outputFiles[0].text
  const src='import "external-init";import "external-unused";'
  assert.equal(await compile(src),'// <stdin>\nimport "external-init";\n')
  assert.equal(await compile('import "external-unused"'),'')
  assert.equal(await compile(src,{treeShaking:false}),'// <stdin>\nimport "external-init";\nimport "external-unused";\n')
  assert.equal(await compile('import {x} from "external-used";read(x)'),
    '// <stdin>\nimport { x } from "external-used";\nread(x);\n')
})
