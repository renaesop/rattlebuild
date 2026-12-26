import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {build,buildSync,context,initialize,stop} from '../index.mjs'

const base={entryPoints:['entry.js'],bundle:true,write:false,format:'esm'}
const files=value=>({'entry.js':'import {label} from "./data"; export const result=label','data.js':'export const label="'+value+'"'})
const emit=async result=>import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))

test('a build owns the instance, unchanged passes can hit the cache and stop releases it',async t=>{
  await stop()
  await initialize()
  const original=WebAssembly.Instance
  let count=0
  // No instance escapes the test. Count the real constructors.
  WebAssembly.Instance=new Proxy(original,{construct(target,args){count++;return new target(...args)}})
  t.after(()=>{ WebAssembly.Instance=original; return stop() })
  const opts={...base,files:files('hello')}
  const first=buildSync(opts).outputFiles[0].text
  assert.equal(count,1)
  assert.equal((await build(opts)).outputFiles[0].text,first)
  assert.equal(count,1)
  const [a,b]=await Promise.all(['x','y'].map(value=>build({...opts,files:files(value)}).then(emit)))
  assert.deepEqual([a.result,b.result],['x','y'])
  assert.equal(count,3)
  await stop()
  assert.equal((await build(opts)).outputFiles[0].text,first)
  assert.equal(count,4)
})

test('colliding inputs, configuration changes and tree-shaking roots invalidate cached passes',async()=>{
  // Equal length, same polynomial hash. A hit still compares all bytes.
  for(const value of ['Aa','BB','Aa']) {
    const output=await emit(buildSync({...base,files:files(value)}))
    assert.equal(output.result,value)
  }
  for(const name of ['a','b','a']) {
    const files={'entry.js':'export {'+name+' as result} from "./data"','data.js':'export const a=ENV,b=ENV+1'}
    const output=await emit(buildSync({...base,files,define:{ENV:name==='a'?'10':'30'}}))
    assert.equal(output.result,name==='a'?10:31)
  }
})

test('every rebuild reads its inputs and resolves plugins again, even after diagnostics',async t=>{
  const absWorkingDir=mkdtempSync(join(tmpdir(),'rb-pass-'))
  const path=join(absWorkingDir,'entry.js')
  let n=0
  const ctx=await context({...base,absWorkingDir,plugins:[{name:'value',setup(b){
    b.onResolve({filter:/^virtual$/},()=>({path:'value',namespace:'value'}))
    b.onLoad({filter:/.*/,namespace:'value'},()=>({contents:'export default '+(++n)}))
  }}]})
  t.after(async()=>{await ctx.dispose();rmSync(absWorkingDir,{recursive:true,force:true})})
  const set=value=>writeFileSync(path,'import n from "virtual"; export const result=n+'+value)
  set(10)
  assert.equal((await emit(await ctx.rebuild())).result,11)
  assert.equal((await emit(await ctx.rebuild())).result,12)
  set(20)
  assert.equal((await emit(await ctx.rebuild())).result,23)
  writeFileSync(path,'export const bad=')
  await assert.rejects(ctx.rebuild())
  writeFileSync(path,' '.repeat(262145))
  await assert.rejects(ctx.rebuild(),/256 KiB/)
  set(10)
  assert.equal((await emit(await ctx.rebuild())).result,10+n)
})

test('warnings are re-evaluated for each policy and never lost on a hit',()=>{
  const files={'entry.js':'export const x={a:1,a:2}'}
  const key='duplicate-object-key'
  for(const level of ['silent','warning','error','warning']) {
    const run=()=>buildSync({...base,files,logOverride:{[key]:level}})
    if(level==='error') assert.throws(run,/Duplicate key/)
    else assert.equal(run().warnings.length,level==='silent'?0:1)
  }
})

test('splitting a TypeScript closing angle updates lookahead before parsing the next token',async()=>{
  const files={'entry.ts':'type Box<T>={item:T}; const x:Box<Box<number>>={item:{item:42}}; export const result=x.item.item'}
  const output=await emit(buildSync({...base,entryPoints:['entry.ts'],files}))
  assert.equal(output.result,42)
})
