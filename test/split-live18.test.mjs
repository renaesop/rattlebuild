import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {buildSync} from '../index.mjs'

const options={entryPoints:['app.js'],bundle:true,write:false,splitting:true,format:'esm',
  metafile:true,outdir:'dist',outExtension:{'.js':'.mjs'}}
function emit(t,files,extra={}){
  const result=buildSync({...options,files,...extra})
  const dir=mkdtempSync(join(tmpdir(),'split-live-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of result.outputFiles){
    assert.ok(file.path.startsWith('/dist/'))
    const name=join(dir,file.path.slice(6))
    mkdirSync(dirname(name),{recursive:true})
    writeFileSync(name,file.contents)
  }
  return {result,open:file=>import(pathToFileURL(join(dir,file)))}
}

test('lazy module namespaces have live local exports and keep their public names',async t=>{
  const files={'app.js':'export const load=key=>import("./parts/"+key+".js"); export const plain=()=>import("./parts/count.js")',
    'parts/count.js':'export let value=41; export {value as saved}; export const bump=()=>++value; export default value'}
  for(const minify of [false,true]){
    const {open,result}=emit(t,files,{minify,sourcemap:'external'})
    const app=await open('app.mjs')
    const [a,b]=await Promise.all([app.load('count'),app.plain()])
    assert.equal(a,b)
    assert.deepEqual(Object.keys(a).sort(),['bump','default','saved','value'])
    assert.equal(a.bump(),42)
    assert.deepEqual([a.value,b.saved,b.default],[42,42,41])
    const lazy=Object.values(result.metafile.outputs).find(o=>o.entryPoint==='parts/count.js')
    assert.deepEqual(lazy.exports,['bump','default','saved','value'])
  }
})

test('static and dynamic references share a mutable module and observe writes on both sides',async t=>{
  const files={'app.js':'import * as state from "./state"; export function read(){return state} export const lazy=()=>import("./state")',
    'state.js':'export let n=1; export function inc(){n++}'}
  const {open}=emit(t,files)
  const app=await open('app.mjs')
  const state=app.read()
  assert.equal(state.n,1)
  const lazy=await app.lazy()
  assert.equal(lazy,state)
  lazy.inc()
  assert.equal(state.n,2)
  state.inc()
  assert.equal(lazy.n,3)
})

test('re-exports stay live across nested dynamic imports without losing module laziness',async t=>{
  const files={'app.js':'import {runs} from "./shared"; export const count=()=>runs;export const start=()=>import("./lazy")',
    'shared.js':'export let runs=0;export function inc(){++runs}',
    'lazy.js':'import {inc} from "./shared";inc(); export {runs as value,inc} from "./shared";export const next=()=>import("./other")',
    'other.js':'export * from "./shared"'}
  const {open}=emit(t,files,{minify:true,chunkNames:'lazy/[name]-[hash]'})
  const app=await open('app.mjs')
  assert.equal(app.count(),0)
  const a=await app.start()
  assert.equal(app.count(),1)
  const b=await a.next()
  assert.equal(b.runs,1)
  b.inc()
  assert.equal(a.value,2)
  a.inc()
  assert.equal(b.runs,3)
  assert.equal(await app.start(),a)
  assert.deepEqual(Object.keys(a).sort(),['inc','next','value'])
})

test('a single isolated user entry exports live bindings for native imports',async t=>{
  const {open}=emit(t,{'app.js':'export let n=1;export function update(){n=42}; export {n as default}'})
  const app=await open('app.mjs')
  app.update()
  assert.deepEqual([app.n,app.default],[42,42])
})

test('isolated ESM entries keep mutable exports with and without splitting',async t=>{
  const files={'app.js':'export let current=41;export function bump(){current++}export default current'}
  for(const splitting of [false,true]){
    const {open}=emit(t,files,{splitting,sourcemap:'external'})
    const m=await open('app.mjs')
    assert.equal(m.current,41)
    m.bump()
    assert.equal(m.current,42)
    assert.equal(m.default,41)
  }
})

test('generated exports avoid user names and preserve read-only namespace access',async t=>{
  const files={
    'app.js':'export const load=()=>import("./lazy")',
    'lazy.js':'import {initial} from "./dep";export let __rb0_live=initial; export function write(){__rb0_live=42}',
    'dep.js':'export const initial=1',
  }
  const {open,result}=emit(t,files)
  const {load}=await open('app.mjs')
  const ns=await load()
  assert.deepEqual(Object.keys(ns).sort(),['__rb0_live','write'])
  assert.equal(ns.__rb0_live,1)
  assert.equal(Object.prototype.toString.call(ns),'[object Module]')
  assert.equal(Object.isExtensible(ns),false)
  assert.equal(Reflect.deleteProperty(ns,'__rb0_live'),false)
  assert.equal(Reflect.set(ns,'__rb0_live',15),false)
  ns.write()
  assert.equal(ns.__rb0_live,42)
  const [path,info]=Object.entries(result.metafile.outputs).find(([,o])=>o.entryPoint==='lazy.js')
  const raw=await open(path.slice(5))
  assert.deepEqual(Object.keys(raw).sort(),info.exports)
  assert.deepEqual(Object.keys(await open('app.mjs')),['load'])
})

test('lazy evaluation failures are cached and do not poison a sibling import',async t=>{
  const files={'app.js':'export const load=name=>import("./parts/"+name+".js")',
    'parts/bad.js':'import "../shared";throw new Error("lazy init");export let x=0',
    'parts/good.js':'export let n=1;export function bump(){return ++n}',
    'shared.js':'export const x=0'}
  const {open}=emit(t,files)
  const {load}=await open('app.mjs')
  const [a,b]=await Promise.allSettled([load('bad'),load('bad')])
  assert.equal(a.status,'rejected')
  assert.equal(a.reason,b.reason)
  assert.equal(a.reason.message,'lazy init')
  assert.equal((await load('good')).bump(),2)
})
