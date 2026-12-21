import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

function code(src,format,define,entry='app.js'){
  const files={[entry]:src,'other.js':'export const k=42'}
  return buildSync({entryPoints:[entry],bundle:true,format,write:false,define,files}).outputFiles[0].text
}
const load=js=>import('data:text/javascript,'+encodeURIComponent(js))

test('a script with a top-level return uses a CommonJS wrapper when bundled into ESM',async()=>{
  const src='if(CONFIG.n===42){return}throw new Error("unreachable")'
  const m=await load(code(src,'esm',{CONFIG:'{"n":42}'}))
  assert.deepEqual(m.default,{})
  const nested=code('export const read=()=>{return 3};export function two(){return 2}','esm')
  assert.doesNotMatch(nested,/__rb\d+_/)
  assert.equal((await load(nested)).read(),3)
})

test('define cannot capture CommonJS wrapper parameters or their members',async()=>{
  for(const [id,replacement] of [['module','{"item":1}'],['module.item','[2]'],
    ['exports','{"item":3}'],['exports.item','[4]']]){
    const src='if(module.item!==void 0||exports.item!==void 0)throw Error("captured");module.exports=CONFIG.n;return'
    const opts={[id]:replacement,CONFIG:'{"n":42}'}
    const esm=await load(code(src,'esm',opts))
    assert.equal(esm.default,42)
    const out={exports:{}}
    Function('module','exports',code(src,'cjs',opts))(out,out.exports)
    assert.equal(out.exports,42)
  }
})

test('ES module exports and standalone transforms can still substitute unbound module or exports',async()=>{
  const define={'module.item':'[3]',exports:'{"n":4}'}
  const esm=await load(code('export const value=module.item[0]+exports.n','esm',define))
  assert.equal(esm.value,7)
  const src='record(module.item[0],exports.n)'
  const standalone=transformSync(src,{define}).code
  const values=[]
  Function('record',standalone)((...v)=>values.push(v))
  Function('record',code(src,'esm',define,'app.mjs'))((...v)=>values.push(v))
  assert.deepEqual(values,[[3,4],[3,4]])
  const mixed=await load(code('import {k} from "./other";module.exports=[k,exports.n]','esm',define))
  assert.deepEqual(mixed.default,[42,undefined])
})
