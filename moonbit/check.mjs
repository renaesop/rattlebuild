import {build,emit} from './build.mjs'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const folder=await mkdtemp(join(tmpdir(),'rattle-esm-'))
const pass=[]
async function run(key,request,fn){
 const result=await build(request)
 const rev=Object.fromEntries(Object.entries(request.files).reverse())
 assert.deepEqual(result,await build({...request,files:rev}))
 const dir=join(folder,key)
 await emit(result,dir)
 const load=file=>import(pathToFileURL(join(dir,file)))
 await fn(await Promise.all(result.entries.map(load)),result)
 pass.push(key)
}
try {
 if(!process.env.JS_ONLY){
 const example=JSON.parse(await readFile(new URL('./example.json',import.meta.url)))
 await run('typescript',example,async ([m],o)=>{
  assert.equal(m.due,42); assert.equal((await m.receipt()).format([12,30]),'USD 42.00')
  assert.equal(o.files.filter(f=>!f.initial).length,1)
  assert.deepEqual(o.omitted,['app/unused.js'])
 })
 }
 await run('two-entries',{entry:['a.js','b.js'],files:{
  'a.js':"export {inc} from './counter';",
  'b.js':"export {n as count} from './counter';",
  'counter.js':'export let n=0;export function inc(){n++}'
 }},([a,b],o)=>{assert.equal(b.count,0);a.inc();assert.equal(b.count,1);assert.equal(o.files.length,3)})
 await run('cycle',{entry:'main.js',files:{
  'main.js':"import {use} from './c';export const start=17;export const result=use()",
  'c.js':"import {start} from './main';export const use=()=>start+25"
 }},([m])=>assert.equal(m.result,42))
 await run('deferred',{entry:'ui/index.js',files:{
  'ui/index.js':"export const label='🌙 中文'; export function open(){return import('../panel.js')}",
  'panel.js':"globalThis.moduleProbe197=(globalThis.moduleProbe197||0)+1;export default 7"
 }},async ([m],o)=>{
  assert.equal(globalThis.moduleProbe197,undefined)
  const panel=await m.open()
  assert.equal(panel.default,7);assert.strictEqual(await m.open(),panel)
  assert.equal(globalThis.moduleProbe197,1)
  assert.equal(o.files.filter(f=>f.initial).length,1)
 })
 await run('static-shared',{entry:'main.js',files:{
  'main.js':"export const load=()=>import('./b.js');export {v} from './a.js'",
  'a.js':"export {v} from './b.js'",
  'b.js':"export const v=await Promise.resolve(42)"
 }},async ([m],o)=>{assert.equal(m.v,42);assert.equal((await m.load()).v,42);assert.ok(o.files.every(f=>f.initial))})
 await run('keep-text',{entry:'main.js',files:{
  'main.js':"// import './bad.js'\nexport const text=\"import './bad.js'\";export {x} from './ok'",
  'ok.mjs':"export const x=1"
 }},([m])=>{assert.equal(m.text,"import './bad.js'");assert.equal(m.x,1)})
 for(const [key,statement,pattern] of [
  ['missing',"import './absent'",/cannot resolve/],
  ['ambiguous',"import './a'",/ambiguous/],
  ['escape',"import '../x'",/outside project/],
  ['computed',"const x='./other.js'; import(x)",/Literal ESM/],
  ['bare',"import 'vendor'",/relative imports/],
  ['url',"import 'https://example.org/a.mjs'",/relative imports/],
  ['meta',"export const url=import.meta.url",/Literal ESM/]
 ]){
  await assert.rejects(build({entry:'main.js',files:{'main.js':statement,'a.js':'','a.mjs':''}}),pattern)
  pass.push(key)
 }
 console.log(JSON.stringify({tests:pass.length,passed:pass},null,2))
}finally{await rm(folder,{recursive:true,force:true})}
