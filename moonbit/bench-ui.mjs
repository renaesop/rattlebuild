// Pass the path to the public four-file trail sample, not a user workspace.
// Only the compiler runs. Its output is compared as data.
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import assert from 'node:assert/strict'
import {context,build} from './build.mjs'

const dir=process.argv[2]
if (!dir) throw Error('Usage: node bench-ui.mjs <playground/example directory>')
const names=['App.tsx','Landscape.tsx','trails.ts','styles.css']
const files=Object.fromEntries(await Promise.all(names.map(async f=>[f,await readFile(join(dir,f),'utf8')])))
const base={files,entry:'App.tsx',jsx:'automatic',external:['react','react/jsx-runtime']}
const observed=[]
const warmups=6,rounds=40
const median=values=>{
 const a=[...values].sort((a,b)=>a-b)
 return +((a[19]+a[20])/2).toFixed(4)
}
for (const [source,before,edit] of [
 ['trails.ts','Moraine Lake',n=>'Trail '+n],
 ['App.tsx','Distance',n=>'Distance '+n],
 ['styles.css','border-radius: 22px',n=>'border-radius: '+(23+n)+'px'],
]) {
 assert.equal(files[source].split(before).length,2,'update the fixture adapter for '+source)
 const rebuild=context()
 const times=[[],[]]
 let prior=await rebuild(base)
 for(let n=0;n<warmups+rounds;n++){
  const input={...base,files:{...files,[source]:files[source].replace(before,edit(n))}}
  const outputs=[]
  for(const k of n%2 ? [0,1] : [1,0]){
   const fn=k?rebuild:build
   const start=performance.now()
   outputs[k]=await fn(input)
   const elapsed=performance.now()-start
   if (n>=warmups) times[k].push(elapsed)
  }
  assert.deepEqual(outputs[1],outputs[0])
  const changed=outputs[1].files.filter((f,i)=>f.code!==prior.files[i].code)
  assert.deepEqual(changed.map(f=>f.source),[source])
  assert.ok(changed[0].code.includes(edit(n)))
  prior=outputs[1]
 }
 const [full,incremental]=times.map(median)
 observed.push({source,full,incremental,speedup:+(full/incremental).toFixed(2),matches:rounds+warmups})
}
console.log(JSON.stringify({node:process.version,unit:'ms',warmups,rounds,observed},null,2))
