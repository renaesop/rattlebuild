// OpenAI Codex assisted with implementation and testing.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,context,emit} from './build.mjs'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const input={
 entry:'entry.tsx',
 files:{
  'entry.tsx':"import {view} from './view'; import {paint} from './paint'; const a:{n?:number}={}; export const cost=<b weight={3}>{a.n??7}</b>",
  'view.ts':"export function view(tag:string,p:{weight:number},value:number){return tag.length+p.weight*value}",
  'paint.ts':"export function paint(tag:string,p:{weight:number},value:number){return 100+tag.length+p.weight*value}",
 },
}
test('changing the classic factory revisits TSX imports on a warm graph',async()=>{
 const temp=await mkdtemp(join(tmpdir(),'moon-factory-'))
 const hot=context()
 try{
  for(const [i,name] of ['view','paint','view'].entries()){
   const request={...input,jsxFactory:name,target:'es2019'}
   const out=await hot(request)
   assert.deepEqual(out,await build(request))
   assert.deepEqual(out.omitted,[name==='view'?'paint.ts':'view.ts'])
   const dir=join(temp,String(i))
   const {entry}=await emit(out,dir)
   const mod=await import(pathToFileURL(join(dir,entry)))
   assert.equal(mod.cost,name==='view'?22:122)
  }
 }finally{await rm(temp,{recursive:true,force:true})}
})
test('target changes invalidate transformed TS modules without changing a raw import',async()=>{
 const hot=context()
 const req={entry:'entry.ts',files:{'entry.ts':"import text from './a.ts?raw';import {read} from './a';export {read,text}",'a.ts':'export const read=(a?:{n:number})=>a?.n??7'}}
 for(const target of ['es2019','esnext','es2019']){
  const result=await hot({...req,target})
  assert.deepEqual(result,await build({...req,target}))
  assert.equal(result.files.find(f=>f.source==='a.ts').code.includes('?.'),target==='esnext')
  assert.ok(result.files.find(f=>f.source==='a.ts?raw').code.includes('?.'))
 }
})
test('JSX fragments and invalid combinations do not poison the graph',async()=>{
 const hot=context(), req={entry:'x.jsx',files:{'x.jsx':'export const example=<><div /></>'},jsxFactory:'h'}
 for(const jsxFragment of ['Group','List']){
  const out=await hot({...req,jsxFragment})
  assert.ok(out.files[0].code.includes(jsxFragment))
  assert.deepEqual(out,await build({...req,jsxFragment}))
 }
 await assert.rejects(hot({...req,jsx:'automatic'}),/classic JSX/)
 await assert.rejects(hot({...req,jsxFactory:' '}),/jsxFactory/)
 await assert.rejects(hot({...req,target:42}),/target/)
 assert.deepEqual(await hot(req),await build(req))
})
