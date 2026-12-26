import {context,build} from './build.mjs'
import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {emit} from './build.mjs'
const count=40, rounds=35, warm=5
function request(k) {
 const files={'main.ts':''}
 const parts=[]
 for(let i=0;i<count;i++){
  const n='n'+i
  files['src/'+n+'.ts']='export const '+n+': number = '+(k%count===i?k*10+i:i)
  files['main.ts']+='import {'+n+'} from "./src/'+n+'";\n'
  parts.push(n)
 }
 files['main.ts']+='export const total: number = '+parts.join('+')
 return {entry:'main.ts',files}
}
const cached=context(),stats=[[],[]]
let previous
async function time(fn,data,i,slot){
 const start=performance.now(),value=await fn(data),ms=performance.now()-start
 if(i>warm)stats[slot].push(ms)
 return value
}
for(let i=1;i<=rounds+warm;i++){
 const data=request(1)
 // Keep edits confined to exactly one module for every iteration.
 data.files['src/n1.ts']='export const n1: number = '+i
 const runs=[build,cached],order=i%2?[0,1]:[1,0],result=[]
 for(const idx of order)result[idx]=await time(runs[idx],data,i,idx)
 assert.deepEqual(result[1],result[0])
 assert.notDeepEqual(result[1],previous)
 previous=result[1]
}
const tmp=await mkdtemp(join(tmpdir(),'rattle-node-'))
try{
 const dir=join(tmp,'run')
 await emit(previous,dir)
 const {total}=await import(pathToFileURL(join(dir,previous.entry)))
 assert.equal(total,780-1+warm+rounds)
} finally {await rm(tmp,{recursive:true,force:true})}
const del=request(1);delete del.files['src/n20.ts']
await assert.rejects(cached(del),/cannot resolve/)
assert.deepEqual(await cached(request(1)),await build(request(1)))
const quant=(l,q)=>[...l].sort((a,b)=>a-b)[Math.ceil(l.length*q)-1]
const [full,inc]=stats.map(l=>({medianMs:quant(l,.5),p95Ms:quant(l,.95)}))
console.log(JSON.stringify({node:process.version,arch:process.arch,platform:process.platform,modules:count+1,changed:1,warm,rounds,full,inc,ratio:full.medianMs/inc.medianMs,outputsCompared:rounds+warm,missingModuleAndRecovery:true,finalValue:819,scope:'in-memory build with Rattlebuild transform, same MoonBit linker, no disk writes timed, warm process only',rawMs:stats},null,2))
