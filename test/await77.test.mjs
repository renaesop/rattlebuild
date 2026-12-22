import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

function options(source,extra={},files={}){
  return {files:{'app.js':source,...files},entryPoints:['app.js'],bundle:true,format:'esm',write:false,...extra}
}
function capture(opts){
  try {printBundle(opts)}
  catch(e){assert.equal(e.scanWarningCount,null);return e.errors}
  assert.fail('expected a scan failure')
}
const span=({location:loc})=>loc&&[loc.file,loc.line,loc.column,loc.length]

test('synchronous outputs report each live await at its original UTF-8 byte offset',()=>{
  const source='console.log("猫"); await ready;\r\n    for await (const row of list) use(row)\nif(false)await skip(); async function inner(){await nested()}'
  for(const format of ['cjs','iife'])for(const bundle of [true,false]){
    const errors=capture(options(source,{format,bundle}))
    const message='Top-level await is currently not supported with the "'+format+'" output format'
    assert.deepEqual(errors.map(e=>e.text),[message,message])
    assert.deepEqual(errors.map(span),[['app.js',1,20,5],['app.js',2,8,5]])
    assert.equal(errors[0].location.lineText,'console.log("猫"); await ready;')
  }
  assert.throws(()=>transformSync('await value',{target:'es2021'}),/configured target environment/)
  assert.doesNotThrow(()=>buildSync(options('if(false)await skip();async function inner(){await read()}',{format:'cjs'})))
})

test('synchronous require points to the shortest live static import chain',()=>{
  const files={
    'start.js':'import "./ignore"; import "./mid"',
    'ignore.js':'export const done=true',
    'mid.js':'export * from "./last"',
    'last.js':'await ready; await next',
  }
  const errors=capture(options('const x=require("./start");\nrequire("./last");require("./app");await 1',{},files))
  assert.equal(errors.length,3)
  assert.deepEqual(errors.map(span),[['app.js',1,16,9],['app.js',2,8,8],['app.js',2,26,7]])
  assert.equal(errors[0].text,'This require call is not allowed because the transitive dependency "last.js" contains a top-level await')
  assert.equal(errors[1].text,'This require call is not allowed because the imported file "last.js" contains a top-level await')
  assert.deepEqual(errors[0].notes.map(n=>n.text),[
    'The file "start.js" imports the file "mid.js" here:',
    'The file "mid.js" imports the file "last.js" here:',
    'The top-level await in "last.js" is here:',
  ])
  assert.deepEqual(errors[0].notes.map(span),[['start.js',1,26,7],['mid.js',1,14,8],['last.js',1,13,5]])
  assert.deepEqual(errors[2].notes.map(span),[['app.js',2,35,5]])
})

test('cycles terminate and dynamic imports do not shorten the static import chain',()=>{
  const files={'a.js':'import("./lazy");import "./b";import "./fast"','b.js':'import "./a";import "./other"',
    'lazy.js':'await 3','other.js':'import "./slow"','fast.js':'await 1','slow.js':'await 2'}
  const errors=capture(options('require("./a");await 1',{},files))
  assert.equal(errors.length,1)
  assert.deepEqual(errors[0].notes.map(n=>n.location.file),['a.js','fast.js'])
  assert.doesNotThrow(()=>buildSync(options('import("./lazy")',{}, {'lazy.js':'await ready'})))
})

test('a synchronous module allocates one empty metadata object and warns per expression',()=>{
  const source='const import_meta=7;record(import_meta,import . meta,import.meta,"import.meta",obj.import.meta)'
  for(const format of ['cjs','iife']){
    const result=buildSync(options(source,{format}))
    const warnings=result.warnings
    assert.deepEqual(warnings.map(span),[['app.js',1,39,13],['app.js',1,53,11]])
    for(const warning of warnings){
      assert.equal(warning.id,'empty-import-meta')
      assert.equal(warning.text,'"import.meta" is not available with the "'+format+'" output format and will be empty')
      assert.deepEqual(warning.notes,[{text:'You need to set the output format to "esm" for "import.meta" to work correctly.',location:null}])
    }
    let seen
    Function('record','obj',result.outputFiles[0].text)((...args)=>{seen=args},{import:{meta:5}})
    assert.deepEqual(seen,[7,{},{},"import.meta",5])
    assert.equal(seen[1],seen[2])
    assert.equal(buildSync(options(source,{format,logOverride:{'empty-import-meta':'silent'}})).warnings.length,0)
    assert.throws(()=>buildSync(options(source,{format,logOverride:{'empty-import-meta':'error'}})),/import\.meta/)
  }
  const native=buildSync(options('record(import.meta.url)'))
  assert.match(native.outputFiles[0].text,/import\.meta\.url/)
  assert.equal(native.warnings.length,0)
})
