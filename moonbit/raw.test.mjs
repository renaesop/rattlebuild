import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {build,context,emit} from './build.mjs'

test('raw is a string, never a script, stylesheet or nested import', async()=>{
 const dir=await mkdtemp(join(tmpdir(),'rattle-text-'))
 const draft="import './missing';\r\nthrow 0;\nexport const Broken = <div>🌿\u2028</script>"
 const css="body { color: red; }"
 const files={
  'main.js':"export {default as draft} from './ui/Draft?raw'; export const load=()=>import('./style.css?raw')",
  'ui/Draft.tsx':draft,'style.css':css,'extra.ts':'',
 }
 try{
  const r=await build({entry:'main.js',files})
  assert.deepEqual(r.omitted,['extra.ts'])
  assert.equal(r.files.find(f=>f.source==='style.css?raw').initial,false)
  const out=await emit(r,join(dir,'out'))
  const mod=await import(pathToFileURL(join(dir,'out',out.entry)))
  assert.equal(mod.draft,draft)
  assert.equal((await mod.load()).default,css)
 }finally{await rm(dir,{recursive:true,force:true})}
})
test('warm cache separates TS text from compiled exports',async()=>{
 const run=context()
 const cfg={entry:'a.js',files:{'a.js':"import './b.ts';import './b.ts?raw';import './b?raw'",'b.ts':'export const n:number=42'}}
 for(const n of [42,50]){
  cfg.files['b.ts']='export const n:number='+n
  const r=await run(cfg)
  assert.equal(r.files.length,3)
  assert.deepEqual(r,await build(cfg))
  assert.equal(r.files.find(f=>f.source==='b.ts?raw').code,'export default '+JSON.stringify(cfg.files['b.ts'])+';')
  assert.ok(!r.files.find(f=>f.source==='b.ts').code.includes(':number'))
 }
})
test('raw text stays in the local virtual tree',async()=>{
 for(const id of ['../b.ts?raw','lib?raw','./b.ts?raw?raw','./b.ts?url','./b.ts?raw#hash','./absent?raw']){
  await assert.rejects(build({entry:'a.js',files:{'a.js':"import '"+id+"'",'b.ts':''}}))
 }
})
