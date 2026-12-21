import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync} from '../index.mjs'

function example(remap){
  return {
    entryPoints:['app'],format:'esm',bundle:true,write:false,metafile:true,charset:'utf8',
    plugins:[{name:'values',setup(api){
      api.onResolve({filter:/.*/},args=>{
        const path=remap && args.path==='value' ? args.with.kind : args.path
        args.with.kind='discarded'
        return {path,namespace:'data'}
      })
      api.onLoad({filter:/.*/},args=>{
        if(args.path==='app')return {contents:'import a from "value" with {kind:"one"};import b from "value" with {kind:"two"};send(a,b)'}
        if(args.with.kind==='one')return {contents:'export default "first"'}
        if(args.with.kind==='two')return {contents:'export default "second"'}
      })
    }}],
  }
}
test('attribute identity follows resolved paths and distinguishes variants of one module',async()=>{
  for(const remap of [true,false]){
    const r=await build(example(remap))
    const out=r.outputFiles[0].text
    const seen=[]
    Function('send',out)((...v)=>seen.push(v))
    assert.deepEqual(seen,[['first','second']])
    assert.equal(out,remap ?
      '// data:one\nvar one_default = "first";\n\n// data:two\nvar two_default = "second";\n\n// data:app\nsend(one_default, two_default);\n':
      "// data:value with { kind: 'one' }\nvar value_default = \"first\";\n\n// data:value with { kind: 'two' }\nvar value_default2 = \"second\";\n\n// data:app\nsend(value_default, value_default2);\n")
    assert.deepEqual(Object.keys(r.metafile.inputs).sort(),remap ? ['data:app','data:one','data:two'] :
      ['data:app',"data:value with { kind: 'one' }","data:value with { kind: 'two' }"])
  }
})
test('flat module linking avoids collisions, ignores property names and evaluates each module once',async()=>{
  for(const minify of [false,true]){
    const options=example(false)
    options.minify=minify
    const seen=[]
    const r=buildSync({files:{
      'app.js':'import x from "./dep";import y from "./dep"; capture(x,y,dep_default,obj.x,"x")',
      'dep.js':'export default 42',
    },entryPoints:['app.js'],metafile:true,format:'esm',write:false,minify})
    Function('capture','dep_default','obj',r.outputFiles[0].text)((...args)=>seen.push(args),3,{x:4})
    assert.deepEqual(seen,[[42,42,3,4,'x']])
    const res=await build(options)
    const values=[]
    Function('send',res.outputFiles[0].text)((...args)=>values.push(args))
    assert.deepEqual(values,[['first','second']])
  }
  assert.throws(()=>buildSync({files:{'app.js':'import {bad} from "./dep";send(bad)','dep.js':'export default 1'},
    entryPoints:['app.js'],metafile:true,format:'esm',write:false}),/Missing export/)
})

test('legacy assertions neither split internal modules nor supply plugin attributes',async()=>{
  const seen=[],resolved=[]
  const result=await build({entryPoints:['app'],bundle:true,format:'esm',write:false,plugins:[{name:'json',setup(api){
    api.onResolve({filter:/.*/},args=>{
      if(args.path==='data') resolved.push(args.with)
      return {path:args.path,namespace:'virtual'}
    })
    api.onLoad({filter:/.*/},args=>{
      if(args.path==='app') return {contents:'import a from "data";import b from "data" assert {type:"json"};import c from "data" with {type:"json"};send(a,b,c,import("data",{assert:{type:"json"}}))'}
      seen.push(args.with)
      return {contents:'{"v":1}',loader:'json'}
    })
  }}]})
  assert.deepEqual(seen,[{},{type:'json'}])
  assert.deepEqual(resolved,[{},{type:'json'},{}])
  let values
  Function('send',result.outputFiles[0].text)((...v)=>{values=v})
  assert.equal(values[0],values[1])
  assert.notEqual(values[0],values[2])
  assert.equal(values[0],(await values[3]).default)
})

test('external ESM preserves static, dynamic and side-effect-only import options',()=>{
  const compile=(code,supported)=>buildSync({entryPoints:['app.js'],files:{'app.js':code},bundle:true,
    format:'esm',external:['data'],write:false,supported}).outputFiles[0].text
  assert.match(compile('import "data" with {type:"json"}'),/import "data" with \{ type: 'json' \};/)
  const js=compile('import a from "data" with {type:"json"};import b from "data" assert {type:"json"};send(a,b,import("data",{with:{type:"json"}}),import("data",{assert:{type:"json"}}))')
  assert.match(js,/from "data" with \{ type: 'json' \};/)
  assert.match(js,/from "data" assert \{ type: 'json' \};/)
  assert.ok(js.includes('import("data", { with: { type: \'json\' } })'))
  assert.ok(js.includes('import("data", { assert: { type: \'json\' } })'))
  assert.doesNotMatch(compile('import "data" with {type:"json"}',{'import-attributes':false}),/ with /)
  assert.doesNotMatch(compile('import "data" assert {type:"json"}',{'import-assertions':false}),/ assert /)
})

test('resolution is cached per importer, kind, path and canonical attribute set',async()=>{
  const seen=[]
  const result=await build({bundle:true,format:'esm',write:false,entryPoints:['entry'],plugins:[{name:'x',setup(api){
    api.onResolve({filter:/.*/},args=>{
      if(args.path==='data') seen.push([args.importer,args.kind,args.with])
      return {path:args.path,namespace:'x'}
    })
    api.onLoad({filter:/.*/},args=>({contents:args.path==='entry'?
      'import "data" with {a:"x",b:"y"};import "data" with {b:"y",a:"x"};import "inner";import("data");import("data")':
      args.path==='inner'?'import "data" with {b:"y",a:"x"}':'capture(1)'}))
  }}]})
  assert.deepEqual(seen,[['entry','import-statement',{a:'x',b:'y'}],['inner','import-statement',{a:'x',b:'y'}],['entry','dynamic-import',{}]])
  assert.ok(result.outputFiles.length)
})

test('external wildcard syntax is validated before reading an entry',()=>{
  assert.throws(()=>buildSync({entryPoints:['missing.js'],external:['a*b*c'],write:false}),{
    message:'Build failed with 1 error:\nerror: External path "a*b*c" cannot have more than one "*" wildcard'})
})

test('external-only CommonJS keeps direct require calls and avoids a synthetic scope',()=>{
  const result=buildSync({platform:'node',stdin:{contents:'require("/assets/file.png")'},write:false,bundle:true,external:['/assets/*.png']})
  assert.equal(result.outputFiles[0].text,'// <stdin>\nrequire("/assets/file.png");\n')
  for(const minify of [true,false]){
    const {outputFiles}=buildSync({platform:'node',stdin:{contents:'module.exports=()=>require("abc")'},write:false,bundle:true,external:['abc'],alias:{abc:'xyz'},packages:'external',minify})
    const mod={}
    Function('require','module',outputFiles[0].text)(key=>key,mod)
    assert.equal(mod.exports(),'xyz')
  }
})
