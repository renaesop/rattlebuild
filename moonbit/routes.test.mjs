// Compare the MoonBit frontier walk with exhaustive all-pairs relaxation.
// These are generated graphs, not contest data or real user projects.
import assert from 'node:assert/strict'
import {build,context,emit} from './build.mjs'
import {link} from './_build/js/release/build/rattlebuild-moon.js'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
let seed=732633
const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>9)%n
let roots=0, checked=0, visits=0
for(let run=0;run<1000;run++){
 const n=2+rand(12)
 const names=Array.from({length:n},(_,i)=>'f'+i+'.js')
 const root=names.filter(()=>rand(4)===0)
 if(!root.length)root.push(names[rand(n)])
 const dist=names.map((a,i)=>names.map((b,j)=>i===j?0:Infinity))
 const files=names.map((path,i)=>{
   let code='',refs=[]
   const count=rand(6)
   for(let ix=0;ix<count;ix++){
     const j=rand(n),deferred=rand(2)===0,spec='./'+names[j]
     dist[i][j]=Math.min(dist[i][j],+deferred)
     code+=deferred?'import("':'import "'
     const lo=code.length
     code+=spec
     refs.push({lo,hi:code.length,spec,deferred})
     code+=deferred?'");':'";'
   }
   return {path,code,refs}
 })
 const edge=dist.map(r=>r.slice())
 for(let k=0;k<n;k++)for(let i=0;i<n;i++)for(let j=0;j<n;j++)
     dist[i][j]=Math.min(dist[i][j],dist[i][k]+dist[k][j])
 const out=JSON.parse(link(JSON.stringify({roots:root,files})))
 assert.deepEqual(out.routes.map(r=>r.root),root)
 roots+=root.length
 const eager=new Set(),reachable=new Set()
 for(let {root:page,visits:tree} of out.routes){
   const row=dist[names.indexOf(page)],seen=new Map()
   assert.equal(tree.length,row.filter(Number.isFinite).length)
   for(let {source,parent,depth} of tree){
     assert(!seen.has(source))
     const j=names.indexOf(source)
     assert.equal(depth,row[j])
     if(source===page)assert.equal(parent,'')
     else{
       assert(seen.has(parent))
       assert.equal(seen.get(parent)+edge[names.indexOf(parent)][j],depth)
     }
     if(!depth)eager.add(source)
     reachable.add(source)
     seen.set(source,depth); visits++
   }
   checked+=n
 }
 assert.deepEqual(new Set(out.files.filter(f=>f.initial).map(f=>f.source)),eager)
 assert.deepEqual(new Set(out.omitted),new Set(names.filter(x=>!reachable.has(x))))
}
const cfg={entry:['store.js','admin.js'],files:{
  'store.js':"export const open = () => import('./card')",
  'admin.js':"export * from './card'",
  'card.js':"export * from './price'",
  'price.js':'export const amount = 42'
}}
const run=context()
const depths=out=>out.routes.map(r=>r.visits.find(v=>v.source==='price.js')?.depth)
const start=await run(cfg)
assert.deepEqual(depths(start),[1,0])
assert(start.files.find(f=>f.source==='price.js').initial)
const folder=await mkdtemp(join(tmpdir(),'rattle-routes-'))
try {
  const dir=join(folder,'out')
  const emitted=await emit(start,dir)
  assert.deepEqual(emitted.routes,start.routes)
  const [store,admin]=await Promise.all(start.entries.map(k=>import(pathToFileURL(join(dir,k)))))
  assert.equal(admin.amount,42)
  assert.equal((await store.open()).amount,42)
} finally {await rm(folder,{recursive:true,force:true})}
await assert.rejects(build({entry:'x.js',files:{'x.js':"export * from './y' with { type:'json' }",'y.js':''}}),/Literal ESM/)
cfg.files['store.js']="export * from './card'"
const changed=await run(cfg)
assert.deepEqual(depths(changed),[0,0])
assert.deepEqual(changed,await build(cfg))
delete cfg.files['card.js']
await assert.rejects(run(cfg),/cannot resolve/)
cfg.files['card.js']="export const x=1"
const fixed=await run(cfg)
assert.deepEqual(fixed.omitted,['price.js'])
assert.deepEqual(depths(fixed),[undefined,undefined])
assert.deepEqual(fixed,await build(cfg))
console.log(JSON.stringify({graphs:1000,seed:732633,roots,checked,visits,warmRebuild:true,removedDependency:true,earlierOnlyGlobalFlag:true},null,2))
