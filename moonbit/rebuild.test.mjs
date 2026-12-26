import { test } from 'node:test'
import assert from 'node:assert/strict'
import { context,build } from './build.mjs'
import { compiler } from './frontend.mjs'
import { newSession } from './_build/js/release/build/rattlebuild-moon.js'
import { parse,init } from 'es-module-lexer'
await init()
const main="export const n: number=42"
test('an unfinished JSX draft does not break a valid entry',async()=>{
 const run=context(), files={'a.ts':main,'b.jsx':'export const Bad=<div>'}
 const first=await run({entry:'a.ts',files})
 assert.deepEqual(first.omitted,['b.jsx'])
 await assert.rejects(run({entry:'b.jsx',files}),/b.jsx:1:/)
 assert.deepEqual(first,await run({entry:'a.ts',files}))
 files['b.jsx']='export const View=<span>OK</span>'
 files['a.ts']="export {View} from './b.jsx'"
 const second=await run({entry:'a.ts',files})
 assert.ok(second.files.some(f=>f.code.includes('React.createElement')))
 assert.deepEqual(second,await build({entry:'a.ts',files}))
})
test('import expression in an unreferenced draft is ignored until linked',async()=>{
 const files={'start.js':'export const x=1','bad.js':'import(path)'}
 assert.deepEqual((await build({entry:'start.js',files})).omitted,['bad.js'])
 files['start.js']="import './bad.js'"
 await assert.rejects(build({entry:'start.js',files}),/Literal ESM imports only: bad.js/)
})
test('do not process any unreachable source text',async()=>{
 const files={'main.js':"export {id} from './id.js'",'id.js':'export const id=1'}
 for(let i=0;i<1000;i++)Object.defineProperty(files,'draft'+i+'.jsx',{
  enumerable:true,get(){throw Error('unreachable text accessed')}
 })
 const result=await build({entry:'main.js',files})
 assert.equal(result.files.length,2)
 assert.equal(result.omitted.length,1000)
})
test('warm graph notices an ambiguous path and then a renamed dependency', async()=>{
 const run=context(),files={'entry.js':"export {id} from './id'",'id.js':'export const id=1'}
 await run({entry:'entry.js',files})
 files['id.mjs']='export const id=2'
 await assert.rejects(run({entry:'entry.js',files}),/ambiguous/)
 delete files['id.js']
 const updated=await run({entry:'entry.js',files})
 assert.deepEqual(updated,await build({entry:'entry.js',files}))
 assert.deepEqual(updated.files.find(f=>f.source==='entry.js').links,['id.mjs'])
})
test('the same dependency is transformed only once per version',async()=>{
 const calls=[]
 const run=compiler(parse,newSession,async (code,{sourcefile})=>{
  calls.push(sourcefile);return {code}
 })
 const files={'one.ts':"import './shared'",'two.ts':"import './shared'",'shared.ts':"export const x=1"}
 const entry=['one.ts','two.ts']
 await run({entry,files})
 assert.deepEqual(calls,['one.ts','two.ts','shared.ts'])
 await run({entry,files})
 assert.equal(calls.length,3)
 files['shared.ts']="export const x=2"
 await run({entry,files})
 assert.deepEqual(calls.slice(3),['shared.ts'])
})
test('a directory ending in a dot is not a JS import',async()=>{
 await assert.rejects(build({entry:'app.js',files:{'app.js':"export {x} from './lib/.'",'lib.js':'export const x=0'}}),/directory import/)
})
test('concurrent rebuilds with equal filenames do not exchange contents',async()=>{
 const run=context()
 const inputs=Array.from({length:10},(_,i)=>({entry:'a.ts',files:{'a.ts':'export const num: number='+i}}))
 const all=await Promise.all(inputs.map(x=>run(x)))
 for (let i=0;i<inputs.length;i++)assert.deepEqual(all[i],await build(inputs[i]))
})

test('overlapping edits on the same file map keep the original dependency',async()=>{
 const run=context(), files={
  'view.tsx':"import {label} from './titles'; export const view=<b>{label}</b>",
  'titles.ts':"export const label:string='first'"
 }
 const config={entry:'view.tsx',files}
 const expected=await build(config)
 const earlier=run(config)
 files['view.tsx']=files['view.tsx'].replaceAll('b>','i>')
 files['titles.ts']="export const label:string='second'"
 const later=run(config)
 const [a,b]=await Promise.all([earlier,later])
 assert.deepEqual(a,expected)
 assert.deepEqual(b,await build(config))
})

test('a pending build can finish if the host removes a dependency',async()=>{
 const run=context(),files={'a.ts':"export {n} from './b'",'b.ts':'export const n:number=1'}
 const expected=await build({entry:'a.ts',files})
 const pending=run({entry:'a.ts',files})
 delete files['b.ts']
 assert.deepEqual(await pending,expected)
 await assert.rejects(run({entry:'a.ts',files}),/cannot resolve/)
 files['b.ts']='export const n:number=2'
 assert.deepEqual(await run({entry:'a.ts',files}),await build({entry:'a.ts',files}))
})

test('compiled and raw requests share one lazy read per file per build',async()=>{
 const run=context()
 let reads=0
 const files={
  'main.js':"import './b.ts';import './b.ts?raw'",
  get 'b.ts'(){
   assert.equal(this,files)
   return 'export const n:number='+(++reads)
  },
  get 'unused.js'(){throw Error('unreachable getter')}
 }
 for(let i=1;i<=2;i++){
  const r=await run({entry:'main.js',files})
  assert.equal(reads,i)
  const source='export const n:number='+i
  assert.deepEqual(r,await build({entry:'main.js',files:{
   'main.js':files['main.js'],'b.ts':source,'unused.js':''
  }}))
 }
})
