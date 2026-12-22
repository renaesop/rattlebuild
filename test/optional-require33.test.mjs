import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync} from '../index.mjs'

const options=(source,files={},format='cjs')=>({files:{'entry.js':source,...files},entryPoints:['entry.js'],format,bundle:true,write:false})
const code=(...args)=>buildSync(options(...args)).outputFiles[0].text

test('a missing require inside try stays lazy and lets catch handle a host failure',()=>{
  const text=code('try{record(require("opt"))}catch(e){record(e.message)}')
  assert.equal(text,'// entry.js\ntry {\n  record(require("opt"));\n} catch (e) {\n  record(e.message);\n}\n')
  const values=[]
  const run=Function('record','require',text)
  run(x=>values.push(x),()=>{throw Error('unavailable')})
  run(x=>values.push(x),name=>name+' loaded')
  assert.deepEqual(values,['unavailable','opt loaded'])
})

test('an available optional dependency is bundled normally and retains its evaluation point',()=>{
  const text=code('record(1);try{record(require("opt"))}catch(e){record(0)}',{
    'node_modules/opt/index.js':'record(2);module.exports=3',
  })
  const events=[]
  Function('record',text)(n=>events.push(n))
  assert.deepEqual(events,[1,2,3])
})

test('an optional miss never turns a mandatory lookup into an external import',()=>{
  for(const source of [
    'try{require("opt")}catch{}require("opt")',
    'require("opt");try{require("opt")}catch{}',
    'try{function f(){return require("opt")}}catch{}',
    'try{const f=()=>require("opt")}catch{}',
    'try{function f(a=require("opt")){}}catch{}',
    'try{function* f(a=require("opt")){}}catch{}',
    'try{class C{method(a=require("opt")){}}}catch{}',
    'try{throw 1}catch{require("opt")}',
    'try{}finally{require("opt")}',
  ]) assert.throws(()=>code(source),/Could not resolve "opt"/,source)
  assert.equal(code('try{}catch{require("opt")}'),'// entry.js\ntry {\n} catch {\n}\n')
})

test('an optional dependency does not swallow plugin errors or errors in an existing module',async()=>{
  const source='try{require("./lib")}catch{}'
  assert.throws(()=>code(source,{'lib.js':'import "missing"'}),/Could not resolve "missing"/)
  await assert.rejects(build({...options(source),plugins:[{name:'policy',setup(b){
    b.onResolve({filter:/lib/},()=>({errors:[{text:'denied'}]}))
  }}]}),/denied/)
})

test('ES module evaluation can catch an unavailable optional require',async()=>{
  const text=code('try{require("opt")}catch(e){exports.caught=true}',{},'esm')
  const mod=await import('data:text/javascript,'+encodeURIComponent(text))
  assert.equal(mod.default.caught,true)
})
