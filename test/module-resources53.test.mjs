import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(src,minify=false)=>transformSync(src,{supported:{using:false},minify}).code
const uri=src=>'data:text/javascript,'+encodeURIComponent(src)
const close=Symbol.dispose||Symbol.for('Symbol.dispose')
const closeAsync=Symbol.asyncDispose||Symbol.for('Symbol.asyncDispose')
let id=0
async function run(src,make,minify=false){
 const key='__fixtureModule'+(++id)
 globalThis[key]=make
 try{return await import(uri(lower('const open=globalThis.'+key+';'+src,minify)))}
 finally{delete globalThis[key]}
}

test('top-level using preserves export clauses, imports and binding identity',async()=>{
 const dep=uri('export const inc=2')
 for(const minify of [false,true]){
  const events=[]
  const mod=await run('using a=open(1);import {inc} from "'+dep+'";export {a as "a!"};'+
   'export {inc as extra} from "'+dep+'";export * from "'+dep+'";'+
   'export let x=a.n+inc;export function change(){x+=1}using b=open(2);export default ()=>[a.n,b.n,x]',
   n=>({n,[close](){events.push(n)}}),minify)
  assert.deepEqual(events,[2,1])
  assert.deepEqual(mod.default(),[1,2,3])
  mod.change()
  assert.equal(mod.x,4)
  assert.equal(mod['a!'].n,1)
  assert.equal(mod.inc,2)
  assert.equal(mod.extra,2)
  assert.equal(mod.default.name,'default')
 }
})

test('hoisted functions and exported classes retain lexical initialization and inner class names',async()=>{
 const log=[]
 const make=n=>({n,[close](){log.push(n)}})
 const mod=await run('using a=open(1);export const value=read();export function read(){return a.n}'+
  'export class C{static nameOf(){return C.name} value=b.n} export function change(){C=null}'+
  'using b=open(2);export default class Example {static read(){return [Example.name,a.n,b.n]}}',make)
 const C=mod.C
 mod.change()
 assert.equal(C.nameOf(),'C')
 assert.equal(new C().value,2)
 assert.equal(mod.value,1)
 assert.deepEqual(mod.default.read(),['Example',1,2])
 assert.deepEqual(log,[2,1])
 assert.throws(()=>lower('using a=open(1);export const x=1; x=2'),/Cannot assign to "x" because it is a constant/)
 // A deferred write can still fail during evaluation, after registration.
 for(const src of ['export const value=later;let later=42','export class C extends Later{} class Later{}',
    'export default b;using b=open(2)','export const x=1;function assign(){x=2} assign()','export class X{static {throw 3}}']){
   log.length=0
   await assert.rejects(run('using a=open(1);'+src,make),err=>src.includes('throw')?err===3:
     src.includes('x=2')?err instanceof TypeError:err instanceof ReferenceError)
   assert.deepEqual(log,[1])
 }
})

test('default declarations and nested destructuring work across module resource scopes',async()=>{
 const make=n=>({n,[close](){}})
 const mod=await run('using a=open(4);export const start=1,{x:[x],y=2}={x:[a.n]};'+
   'export let [z]=[start+x+y];export function bump(){z++}export default class { read(){return z} }',make)
 assert.deepEqual([mod.start,mod.x,mod.y,mod.z],[1,4,2,7])
 assert.equal(mod.default.name,'default')
 mod.bump()
 assert.equal(new mod.default().read(),8)
 const f=await run('using x=open(5);export default function(){using y=open(7);return x.n+y.n}',make)
 assert.equal(f.default(),12)
 const log=[]
 await assert.rejects(run('using a=open(1);export const {x}=null',n=>({[close](){log.push(n)}})),TypeError)
 assert.deepEqual(log,[1])
})

test('module cleanup waits before rejection and suppresses the original evaluation failure',async()=>{
 const log=[]
 const make=n=>({async [closeAsync](){log.push(n);await 0;log.push(-n);if(n===1)throw 'dispose'}})
 await assert.rejects(run('await using a=await open(1);export const value=await Promise.resolve(42);'+
   'await using b=open(2);export default await Promise.reject("body")',make),e=>
    e.name==='SuppressedError' && e.error==='dispose' && e.suppressed==='body')
 assert.deepEqual(log,[2,-2,1,-1])
})

test('lowered resources keep export getters visible after module record extraction',async()=>{
 const {buildSync}=await import('../index.mjs')
 const source='using r={n:42,[Symbol.dispose||Symbol.for("Symbol.dispose")](){this.n++}};export const v=r.n;export function read(){return r.n}'
 const supported={using:false}
 for(const format of ['esm','cjs']){
  for(const minify of [false,true]){
   const {outputFiles}=buildSync({supported,bundle:true,format,write:false,entryPoints:['e.js'],files:{'e.js':source},minify})
   const code=outputFiles[0].text
   let module={exports:{}}
   if(format==='esm')module.exports=await import(uri(code))
   else Function('module','exports',code)(module,module.exports)
   assert.equal(module.exports.v,42)
   assert.equal(module.exports.read(),43)
  }
 }
 const converted=transformSync(source,{supported,format:'cjs'}).code
 const out={exports:{}}
 Function('module','exports',converted)(out,out.exports)
 assert.equal(out.exports.read(),43)
})

test('destructuring closures see live exports and dispose on abrupt initialization',async()=>{
 const events=[]
 const make=()=>({[close](){events.push('closed')}})
 for(const minify of [false,true]){
   const mod=await run('using a=open();export let {x=1,read=()=>x,inc=()=>++x}={};export function set(n){x=n}',make,minify)
   assert.equal(mod.read(),1)
   mod.set(41)
   assert.equal(mod.read(),41)
   assert.equal(mod.inc(),42)
   assert.equal(mod.x,42)
   const array=await run('using a=open();export let [x,get]=[1,()=>x];x=42',make,minify)
   assert.equal(array.get(),42)
   await assert.rejects(run('using a=open();export let {x=x}={}',make,minify),ReferenceError)
   await assert.rejects(run('using a=open();export let [x,f=()=>x]=null',make,minify),TypeError)
 }
 assert.deepEqual(events,Array(8).fill('closed'))
})

test('mixed module destructuring preserves early reads and late closure writes',async()=>{
 for(const minify of [false,true]){
   const events=[]
   const make=()=>({[close](){events.push('closed')}})
   for(const pattern of ['{x=x,f=()=>x}={}','[x=typeof x,f=()=>x]=[]',
     '{x=y,y=1,f=()=>y}={}','{[x]:x=1,f=()=>x}={}','[[x]=[x],f=()=>x]=[]',
     '{x=({y}),y=1,f=()=>y}={}']){
     await assert.rejects(run('using r=open();export let '+pattern,make,minify),ReferenceError,pattern)
   }
   const mod=await run('using r=open();export let {x=x,y=x,f=()=>++x,z=false&&z}={x:1}',make,minify)
   assert.equal(mod.y,1)
   assert.equal(mod.z,false)
   assert.equal(mod.f(),2)
   assert.equal(mod.x,2)
   const classes=await run('using r=open();export let {Widget=class {read=x},x=42}={}',make,minify)
   assert.equal(new classes.Widget().read,42)
   await assert.rejects(run('using r=open();export let {Widget=class {static read=x},x=42}={}',make,minify),ReferenceError)
   assert.deepEqual(events,Array(9).fill('closed'))
 }
})
