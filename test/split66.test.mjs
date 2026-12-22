import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {buildSync,printBundle} from '../index.mjs'

const options=(files,entryPoints=['app.js'])=>({files,entryPoints,bundle:true,splitting:true,
  format:'esm',outdir:'out',outExtension:{'.js':'.mjs'},write:false,metafile:true})

function install(t,setup) {
  const dir=mkdtempSync(join(tmpdir(),'split-cjs-'))
  const result=buildSync(setup)
  globalThis.splitEvents=[]
  t.after(()=>{
    delete globalThis.splitEvents
    delete globalThis.splitAPI
    rmSync(dir,{recursive:true,force:true})
  })
  for(const file of result.outputFiles){
    assert.match(file.path,/^\/out\/[^/]+$/)
    assert.ok(!file.text.includes('\0'))
    writeFileSync(join(dir,file.path.slice(5)),file.contents)
  }
  return {result,load:(name='app')=>import(pathToFileURL(join(dir,name+'.mjs')))}
}

test('two entry points share a lazy factory and retry after the first call throws',async t=>{
  const setup=options({
    'app.js':'globalThis.splitAPI=()=>require("./state")',
    'read.js':'const {value}=require("./state");globalThis.splitEvents.push(value)',
    'state.js':'if(globalThis.splitEvents.push("init")===1)throw Error("again");exports.value=42'
  },['app.js','read.js'])
  const {load,result}=install(t,setup)
  await load()
  assert.deepEqual(splitEvents,[])
  assert.throws(()=>splitAPI(),/again/)
  await load('read')
  assert.equal(splitAPI(),splitAPI())
  assert.equal(splitAPI().value,42)
  assert.deepEqual(splitEvents,['init','init',42])
  assert.equal(result.outputFiles.length,3)
  assert.match(result.outputFiles[1].text,/var \{ value \} = require_state\(\);/)
  assert.deepEqual(result.metafile.outputs['out/app.mjs'].imports,result.metafile.outputs['out/read.mjs'].imports)
})

test('dynamic CommonJS import evaluates the module once and exposes its default',async t=>{
  const setup=options({'app.js':'globalThis.splitAPI=()=>import("./item")',
    'item.js':'globalThis.splitEvents.push("init");module.exports={x:5}'})
  const {load}=install(t,setup)
  await load()
  assert.deepEqual(splitEvents,[])
  const [a,b]=await Promise.all([splitAPI(),splitAPI()])
  assert.equal(a,b)
  assert.deepEqual(a.default,{x:5})
  assert.deepEqual(splitEvents,['init'])
  assert.match(printBundle(setup).outputFiles[1].text,/\nexport default require_item\(\);\n$/)
})

test('static bindings see property updates on the same dynamically loaded object',async t=>{
  const setup=options({'app.js':'import {x as v} from "./item";globalThis.splitAPI=[()=>v,import("./item")]',
    'item.js':'globalThis.splitEvents.push("once");exports.x=5'})
  const {load,result}=install(t,setup)
  await load()
  const [read,later]=splitAPI
  assert.equal(read(),5)
  const item=await later
  item.default.x=8
  assert.equal(read(),8)
  assert.deepEqual(splitEvents,['once'])
  assert.equal(result.outputFiles.filter(o=>o.text.includes('var require_item = ')).length,1)
  assert.deepEqual(result.metafile.outputs['out/app.mjs'].imports.map(x=>x.kind),['import-statement','dynamic-import'])
})

test('split glob tables share one factory per file and distinguish throws from rejections',async t=>{
  const setup=options({'app.js':'globalThis.splitAPI=[x=>require("./lib/"+x),x=>import("./lib/"+x)]',
    'lib/red.js':'globalThis.splitEvents.push("red");exports.color="red"',
    'lib/blue.js':'globalThis.splitEvents.push("blue");exports.color="blue"'})
  const {load,result}=install(t,setup)
  await load()
  const [read,later]=splitAPI
  assert.deepEqual(splitEvents,[])
  assert.throws(()=>read('none.js'),/Module not found/)
  await assert.rejects(later('none.js'),/Module not found/)
  const red=read('red.js')
  assert.equal(red.color,'red')
  assert.equal((await later('red.js')).default,red)
  assert.deepEqual(splitEvents,['red'])
  assert.equal((await later('blue.js')).default,read('blue.js'))
  assert.deepEqual(splitEvents,['red','blue'])
  assert.equal(result.outputFiles.length,6)
  assert.equal(result.outputFiles.filter(o=>o.text.includes('var __commonJS = ')).length,1)
})

test('widening a destructured local preserves the TDZ and constant assignment errors',async t=>{
  const setup=options({
    'app.js':'try{globalThis.splitEvents.push(value)}catch(e){globalThis.splitEvents.push(e.name)}'+
      'const {value}=require("./state");globalThis.splitEvents.push(value)',
    'read.js':'const {value}=require("./state");globalThis.splitEvents.push(value)',
    'state.js':'exports.value=42'
  },['app.js','read.js'])
  const {load}=install(t,setup)
  await load()
  await load('read')
  assert.deepEqual(splitEvents,['ReferenceError',42,42])
  setup.files['read.js']='const {value}=require("./state");value=1'
  assert.throws(()=>buildSync(setup),/Cannot assign to "value" because it is a constant/)
})

test('factory and namespace names do not capture source bindings',async t=>{
  const setup=options({'app.js':'import {n} from "./item";const import_item=4,require_item=3;'+
    'globalThis.splitAPI=[n,import_item,require_item,()=>import("./item")]',
    'item.js':'const __commonJS=2;exports.n=__commonJS'})
  const {load}=install(t,setup)
  await load()
  assert.deepEqual(splitAPI.slice(0,3),[2,4,3])
  assert.deepEqual((await splitAPI[3]()).default,{n:2})
})
