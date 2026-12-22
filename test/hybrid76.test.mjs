import {SourceMap} from 'node:module'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {buildSync} from '../index.mjs'

function fixture(t,producer,consumer,options={}){
  const files={'state.js':producer,'reader.js':consumer}
  const result=buildSync({files,entryPoints:['state.js','reader.js'],bundle:true,format:'esm',
    write:false,splitting:true,metafile:true,outdir:'out',outExtension:{'.js':'.mjs'},...options})
  const dir=mkdtempSync(join(tmpdir(),'hybrid-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of result.outputFiles){
    assert.ok(file.path.startsWith('/out/'))
    const path=join(dir,file.path.slice(5))
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,file.contents)
  }
  return {open:name=>import(pathToFileURL(join(dir,name+'.mjs'))),outputs:result.metafile.outputs,files:result.outputFiles}
}

const state=`
  export let foo=2
  export function increment(){return ++foo}
  export {foo as count}
  export default foo
  globalThis.__hybrid76++
`
const reader='export const bar=require("./state");export function read(){return require("./state").foo}'

for(const first of ['state','reader']){
  test('split require and ESM stay live when loading '+first+' first',async t=>{
    t.after(()=>{delete globalThis.__hybrid76})
    for(const minify of [false,true]){
      globalThis.__hybrid76=0
      const {open,outputs}=fixture(t,state,reader,{minify})
      const initial=await open(first)
      const early=first==='state'?initial:initial.bar
      assert.equal(globalThis.__hybrid76,1)
      assert.equal(early.increment(),3)
      const esm=await open('state')
      const cjs=await open('reader')
      assert.deepEqual(Object.keys(esm),['count','default','foo','increment'])
      assert.deepEqual(Object.keys(cjs),['bar','read'])
      assert.deepEqual(outputs['out/state.mjs'].exports,['count','default','foo','increment'])
      assert.equal(cjs.bar.__esModule,true)
      assert.equal(esm.increment,cjs.bar.increment)
      assert.deepEqual([esm.foo,esm.count,cjs.bar.foo,cjs.read()],[3,3,3,3])
      assert.equal(cjs.bar.increment(),4)
      assert.deepEqual([esm.foo,esm.count,esm.default],[4,4,2])
      assert.equal(esm.increment(),5)
      assert.deepEqual([cjs.bar.foo,cjs.bar.count,cjs.bar.default,cjs.read()],[5,5,2,5])
      assert.equal(await open(first),initial)
      assert.equal(globalThis.__hybrid76,1)
    }
  })
}

test('requiring an entry inside a callback leaves its side effects lazy',async t=>{
  globalThis.__hybrid76=0
  t.after(()=>{delete globalThis.__hybrid76})
  const {open}=fixture(t,state,'export const later=()=>require("./state");export const lazy=()=>import("./state")')
  const {later,lazy}=await open('reader')
  assert.equal(globalThis.__hybrid76,0)
  const fromRequire=later()
  assert.equal(globalThis.__hybrid76,1)
  assert.equal(fromRequire,later())
  const fromImport=await lazy()
  assert.equal(fromImport,await open('state'))
  fromRequire.increment()
  assert.equal(fromImport.foo,3)
  fromImport.increment()
  assert.equal(later().foo,4)
  assert.equal(globalThis.__hybrid76,1)
})

test('uninitialized named exports stay live after a later write',async t=>{
  const {open}=fixture(t,'export let foo; export function set(n){foo=n}',reader)
  const [esm,cjs]=await Promise.all([open('state'),open('reader')])
  assert.equal(esm.foo,undefined)
  cjs.bar.set(8)
  assert.equal(esm.foo,8)
  esm.set(9)
  assert.equal(cjs.read(),9)
})

test('a failed split ESM evaluation is cached across require and import',async t=>{
  globalThis.__hybrid76=0
  t.after(()=>{delete globalThis.__hybrid76})
  const {open}=fixture(t,'export let value=3;globalThis.__hybrid76++;throw Error("state failed")',
    'export const later=()=>require("./state")')
  const {later}=await open('reader')
  assert.equal(globalThis.__hybrid76,0)
  let failure
  assert.throws(later,e=>{failure=e;return e.message==='state failed'})
  await assert.rejects(open('state'),e=>e===failure)
  assert.throws(later,e=>e===failure)
  assert.equal(globalThis.__hybrid76,1)
})

test('an initially empty slot remains shared when the loader also performs work',async t=>{
  globalThis.__hybrid76=0
  t.after(()=>{delete globalThis.__hybrid76})
  const {open}=fixture(t,'export let foo;export function set(n){foo=n}globalThis.__hybrid76++',
    'module.exports=()=>require("./state")')
  const reader=await open('reader')
  assert.equal(globalThis.__hybrid76,0)
  const api=reader.default()
  assert.equal(api.foo,undefined)
  const esm=await open('state')
  api.set(42)
  assert.equal(esm.foo,42)
  assert.equal(globalThis.__hybrid76,1)
})

test('a mapped shared declaration remains connected to a CommonJS entry',async t=>{
  const {open,files}=fixture(t,'export let foo=2;export function increment(){foo++}',
    'module.exports=require("./state")',{sourcemap:'external'})
  const code=files.find(f=>f.path.includes('/chunk-') && f.path.endsWith('.mjs'))
  const map=JSON.parse(files.find(f=>f.path===code.path+'.map').text)
  assert.deepEqual(map.sources,['../state.js'])
  const line=code.text.split('\n').findIndex(text=>text.startsWith('let foo'))
  const original=new SourceMap(map).findEntry(line,4)
  assert.deepEqual([original.originalLine,original.originalColumn],[0,11])
  const esm=await open('state')
  const cjs=await open('reader')
  cjs.default.increment()
  assert.equal(esm.foo,3)
  esm.increment()
  assert.equal(cjs.default.foo,4)
})

test('an early read through a hoisted function still rejects before initialization',async t=>{
  const {open}=fixture(t,'read();export let foo=1;export function read(){return foo}',
    'module.exports=()=>require("./state")')
  const {default:later}=await open('reader')
  assert.throws(later,ReferenceError)
  await assert.rejects(open('state'),ReferenceError)
})

test('the loader never turns const assignment into an ordinary mutable slot',async t=>{
  for(const op of ['value++','value=5','[value]=[5]','({value}={value:5})']){
    const source='export const value=4;export function assign(){'+op+'}export function read(){return value}'
    assert.throws(()=>fixture(t,source,'module.exports=require("./state")'),
      /Cannot assign to "value" because it is a constant/)
  }
  const {open}=fixture(t,'export const value=4;export function assign(){eval("value++")}',
    'module.exports=require("./state")')
  const esm=await open('state')
  const cjs=await open('reader')
  assert.throws(esm.assign,TypeError)
  assert.throws(cjs.default.assign,TypeError)
  assert.equal(esm.value,4)
})

test('eval and implicit arguments remain in their original function scopes',async t=>{
  const source=`
    export let value = 2
    export function make(input) {
      const local = input + 3
      return () => [arguments[0], eval("local"), eval("value")]
    }
    export function change() { value++ }
  `
  const {open}=fixture(t,source,'module.exports=require("./state")')
  const esm=await open('state')
  const cjs=await open('reader')
  const a=esm.make(7),b=cjs.default.make(11)
  cjs.default.change()
  assert.deepEqual(a(),[7,10,3])
  assert.deepEqual(b(),[11,14,3])
})

test('a deferred function still captures its own arguments when no eval is present',async t=>{
  const {open}=fixture(t,'export function make(){return ()=>arguments[0]}',
    'module.exports=require("./state")')
  const esm=await open('state')
  const cjs=await open('reader')
  const a=esm.make(3),b=cjs.default.make(9)
  assert.deepEqual([b(),a()],[9,3])
})

test('module locals cannot replace the intrinsic objects used by the namespace helpers',async t=>{
  const {open}=fixture(t,'const Object=5;export function get(){return Object}',
    'module.exports=require("./state")')
  const esm=await open('state')
  const cjs=await open('reader')
  assert.equal(cjs.default.get(),5)
  assert.equal(esm.get(),5)
})
