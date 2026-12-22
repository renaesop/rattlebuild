import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs'
import {buildSync} from '../index.mjs'

const build=(files,extra={})=>buildSync({files,entryPoints:['entry.js'],format:'esm',bundle:true,
  write:false,outdir:'out',outExtension:{'.js':'.mjs'},...extra})
let serial=0
function load(t,files,options,probe={}){
  const name='__rbProbe54_'+(++serial)
  globalThis[name]=probe
  t.after(()=>delete globalThis[name])
  const input=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,v.replaceAll('probe','globalThis.'+name)]))
  const {outputFiles}=build(input,options)
  if(!options.splitting){
    assert.equal(outputFiles.length,1)
    return import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))
  }
  const dir=mkdtempSync(join(tmpdir(),'rb-async-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  for(const file of outputFiles){
    assert.match(file.path,/^\/out\//)
    const path=join(dir,file.path.slice(5))
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,file.contents)
  }
  return import(pathToFileURL(join(dir,'entry.mjs')))
}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
for(const splitting of [false,true]) for(const minify of [false,true]){
  const opts={splitting,minify}
  const label=' (splitting='+splitting+', minify='+minify+')'
  test('independent modules start in order before either await resolves'+label,{timeout:6000},async t=>{
    let enter,releaseA,releaseB
    const entered=new Promise(resolve=>enter=resolve)
    const log=[]
    const active=load(t,{
      'entry.js':'import {a} from "./a";import {b} from "./b";probe.log.push("entry");export let total=a+b;export function inc(){++total}',
      'a.js':'probe.log.push("a");export const a=await probe.a;probe.log.push("A")',
      'b.js':'probe.log.push("b");probe.enter();export const b=await probe.b;probe.log.push("B")'
    },opts,{log,enter,a:new Promise(r=>releaseA=r),b:new Promise(r=>releaseB=r)})
    await Promise.race([entered,active.then(()=>assert.fail('entry finished before dependencies'))])
    assert.deepEqual(log,['a','b'])
    releaseB(2)
    await tick()
    assert.deepEqual(log,['a','b','B'])
    releaseA(40)
    const mod=await active
    assert.deepEqual(log,['a','b','B','A','entry'])
    assert.equal(mod.total,42)
    mod.inc()
    assert.equal(mod.total,43)
  })
  test('dynamic imports share a lazy module and a cyclic static dependency'+label,{timeout:6000},async t=>{
    const log=[]
    const mod=await load(t,{
      'entry.js':'export const read=()=>import("./a");export const other=()=>import("./b")',
      'a.js':'import {b} from "./b";import {n} from "./dep";export function a(){return b()+n}probe.push("a")',
      'b.js':'import {a} from "./a";export function b(){return typeof a}probe.push("b")',
      'dep.js':'probe.push("start");export const n=await Promise.resolve("!");probe.push("end")'
    },opts,log)
    assert.deepEqual(log,[])
    const [a,b,again]=await Promise.all([mod.read(),mod.other(),mod.read()])
    assert.equal(a,again)
    assert.equal(a.a(),'function!')
    assert.equal(b.b(),'function')
    assert.deepEqual(log.slice().sort(),['a','b','end','start'])
    assert.ok(log.indexOf('a')>log.indexOf('end'))
  })
  test('rejected dependencies skip importers and cache the original thrown value'+label,{timeout:6000},async t=>{
    const failure={tag:'failure'},events=[]
    const mod=await load(t,{
      'entry.js':'export const load=()=>import("./dep");export const direct=()=>import("./leaf")',
      'dep.js':'import "./leaf";probe.events.push("bad")',
      'leaf.js':'probe.events.push("once");await Promise.reject(probe.failure)'
    },opts,{events,failure})
    const pair=await Promise.allSettled([mod.load(),mod.load()])
    for(const result of pair){assert.equal(result.status,'rejected');assert.equal(result.reason,failure)}
    await assert.rejects(mod.load(),e=>e===failure)
    await assert.rejects(mod.direct(),e=>e===failure)
    assert.deepEqual(events,['once'])
  })
  test('entry self import waits for completion without re-running its body'+label,{timeout:6000},async t=>{
    const events=[]
    const mod=await load(t,{
      'entry.js':'probe.push("enter");export const pending=import("./entry");export let n=await Promise.resolve(41);++n;probe.push("end");export const inc=()=>++n'
    },opts,events)
    const again=await mod.pending
    assert.equal(again.n,42)
    assert.equal(again.inc(),43)
    assert.equal(mod.n,43)
    assert.deepEqual(events,['enter','end'])
  })
}

test('cycles expose hoisted functions but retain uninitialized bindings',async t=>{
  for(const splitting of [false,true]){
    const files={
      'entry.js':'export const value=await import("./a")',
      'a.js':'import {b} from "./b";export function get(){return 42}export const n=await b',
      'b.js':'import {get} from "./a";export const b=get()'
    }
    assert.equal((await load(t,files,{splitting})).value.n,42)
    await assert.rejects(load(t,{...files,'b.js':'import {n} from "./a";export const b=n'},{splitting}),ReferenceError)
  }
})

test('require cannot synchronously load a transitive async dependency',()=>{
  for(const splitting of [false,true]){
    const deps={'mid.js':'export * from "./leaf"','leaf.js':'export let x=await 1'}
    assert.throws(()=>build({...deps,'entry.js':'require("./mid")'},{splitting}),/top-level await|asynchronous module/i)
  }
})

test('re-exports stay live after a parallel dependency has settled',async t=>{
  for(const splitting of [false,true])for(const minify of [false,true]){
    const mod=await load(t,{
      'entry.js':'export {n as count,inc,assign,other,read,dec,set} from "./barrel";import "./side"',
      'barrel.js':'export * from "./dep"',
      'dep.js':'export let n=await 1;export function inc(){return n++}export function assign(){({n}={n:8})}export const other=(n)=>++n;export const read=()=>n;export function dec(){--n}export function set(x){n=x}',
      'side.js':'await 0'
    },{splitting,minify})
    assert.equal(mod.count,1)
    assert.equal(mod.inc(),1)
    assert.equal(mod.count,2)
    mod.assign()
    assert.equal(mod.count,8)
    assert.equal(mod.other(1),2)
    assert.equal(mod.count,8)
    mod.dec()
    assert.equal(mod.count,7)
    mod.set(42)
    assert.equal(mod.read(),42)
    assert.equal(mod.count,42)
  }
})

test('entry bindings cannot shadow runtime intrinsics or dependency globals',async t=>{
  for(const minify of [true,false]){
    const mod=await load(t,{
      'entry.js':'import {fn} from "./dep";import "./side";export const Object=1,Promise=2,Symbol=3,Proxy=4,Reflect=5;export let outside=6;export function use(){return {outside,fn:fn()}}',
      'dep.js':'await Promise.resolve();export function fn(){return typeof outside}',
      'side.js':'await 0'
    },{minify})
    assert.deepEqual([mod.Object,mod.Promise,mod.Symbol,mod.Proxy,mod.Reflect],[1,2,3,4,5])
    assert.deepEqual(mod.use(),{outside:6,fn:'undefined'})
  }
})

test('an error during synchronous evaluation skips later dependencies of an async module',async t=>{
  for(const splitting of [true,false]){
    const events=[]
    const mod=await load(t,{
      'entry.js':'export const load=()=>import("./outer")',
      'outer.js':'import "./a";import "./b";probe.push("outer")',
      'a.js':'import "./error";await 1',
      'b.js':'probe.push("b")',
      'error.js':'probe.push("error");throw 123'
    },{splitting},events)
    await assert.rejects(mod.load(),e=>e===123)
    await assert.rejects(mod.load(),e=>e===123)
    assert.deepEqual(events,['error'])
  }
})

test('an awaited shared leaf unblocks synchronous ancestors in evaluation order',async t=>{
  for(const splitting of [true,false]){
    const log=[]
    await load(t,{
      'entry.js':'import "./first";import "./other";probe.push("entry")',
      'first.js':'import "./sub";probe.push("first")',
      'sub.js':'import "./leaf";probe.push("sub")',
      'other.js':'import "./leaf";probe.push("other")',
      'leaf.js':'await 0;probe.push("leaf")'
    },{splitting},log)
    assert.deepEqual(log,['leaf','sub','first','other','entry'])
  }
})
