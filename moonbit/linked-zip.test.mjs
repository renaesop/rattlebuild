import {test} from 'node:test'
import assert from 'node:assert/strict'
import {moduleZip,sampleRunner} from './linked-zip.mjs'

const result={entry:'m0.mjs',entries:['m0.mjs'],external:[],files:[
  {source:'src/demo.js',name:'m0.mjs',code:'123456789'}]}
const source={files:{'src/demo.js':'export default 1'}}
test('stored records have a stable CRC and stable bytes',async()=>{
  const archive=moduleZip(result)
  assert.equal(archive.type,'application/zip')
  const raw=await archive.arrayBuffer()
  assert.deepEqual(raw,await moduleZip(result).arrayBuffer())
  const view=new DataView(raw)
  assert.equal(view.getUint32(0,true),0x04034b50)
  assert.equal(view.getUint32(14,true),0xcbf43926)
  assert.equal(view.getUint32(raw.byteLength-22,true),0x06054b50)
  assert.equal(view.getUint16(raw.byteLength-12,true),2)
  const index=view.getUint32(raw.byteLength-6,true)
  assert.equal(view.getUint32(index,true),0x02014b50)
  assert.equal(view.getUint32(index+16,true),0xcbf43926)
})
test('archive accepts only unique linker filenames and valid entry references',()=>{
  const f=result.files[0]
  for(const name of ['../m0.mjs','m0.mjs/extra','main.js','manifest.json','demo.mjs','m1.mjs\n']){
    assert.throws(()=>moduleZip({...result,files:[f,{...f,name}]}),/output/)
  }
  assert.throws(()=>moduleZip({...result,files:[f,f]}),/output/)
  assert.throws(()=>moduleZip({...result,entries:['m0.mjs','m2.mjs']}),/entry/)
  assert.throws(()=>moduleZip({...result,entries:[]}),/entry/)
})
test('no demo program for local inputs, edits, externals or classic mode',()=>{
  assert.equal(sampleRunner('local',source,source,result),'')
  assert.equal(sampleRunner('ts',source,{files:{}},result),'')
  assert.equal(sampleRunner('jsx',source,{...source,mode:'classic'},result),'')
  assert.equal(sampleRunner('jsx',source,source,{...result,external:['react']}),'')
  assert.ok(sampleRunner('ts',source,source,result).includes('./m0.mjs'))
})
