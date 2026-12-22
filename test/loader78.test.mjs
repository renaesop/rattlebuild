import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync} from '../index.mjs'

function compile(source,files={},options={}) {
  return buildSync({files:{'entry.js':source,'data.json':'{"color":"red"}',...files},
    entryPoints:['entry.js'],bundle:true,format:'esm',write:false,...options})
}

function failure(...args) {
  try { compile(...args) } catch(error) {
    assert.ok(error.errors?.length)
    return error
  }
  assert.fail('Expected a build failure')
}

const point=({location:p})=>[p.file,p.line,p.column,p.length]

test('invalid package metadata uses the JSON parser and the manifest location',()=>{
  const source='import "box"'
  for(const [json,message,column,length] of [
    ['{\n  // bad\n  "a":1\n}','JSON does not support comments',2,6],
    ['{\n  "a":"💡",\n}','JSON does not support trailing commas',12,1],
    ['{\n  "a":[0,]\n}','JSON does not support trailing commas',8,1],
    ['{\n  unquoted: 1\n}','Expected string in JSON but found "unquoted"',2,8],
  ]) {
    const {errors:[error]}=failure(source,{'node_modules/box/package.json':json,'node_modules/box/index.js':''})
    assert.equal(error.text,message)
    assert.deepEqual(point(error),['node_modules/box/package.json',2,column,length])
  }
  compile(source,{'node_modules/box/package.json':'{"note":"//,}"}','node_modules/box/index.js':''})
})

test('legacy assertions check the actual loader, including a cached module and a dynamic import',()=>{
  const source='import "./data.json";\nimport d from "./data.json" assert {\n  "type" : "json"\n};\nimport("./data.json", {assert:{type:"json"}})'
  const {errors}=failure(source,{}, {loader:{'.json':'text'}})
  assert.deepEqual(errors.map(m=>m.text),Array(2).fill('The file "data.json" was loaded with the "text" loader'))
  assert.deepEqual(errors.map(point),[['entry.js',2,14,13],['entry.js',5,7,13]])
  assert.deepEqual(errors.map(m=>point(m.notes[0])),[['entry.js',3,2,15],['entry.js',5,31,11]])
  assert.equal(errors[0].notes[0].text,'This import assertion requires the loader to be "json" instead:')
  assert.equal(errors[0].notes[1].location,null)
  const output=compile('import d from "./data.json" with {type:"json"}; use(d)',{},{loader:{'.json':'text'}})
  assert.match(output.outputFiles[0].text,/color: "red"/)
})

test('JSON assertion checks use the requested name and omit erased TypeScript imports',()=>{
  const source='import {color as shade} from "./data.json" assert {type:"json"};\nexport {color as default} from "./data.json" assert {type:"json"}'
  const {errors}=failure(source)
  assert.deepEqual(errors.map(e=>e.text),Array(2).fill('Cannot use non-default import "color" with a JSON import assertion'))
  assert.deepEqual(errors.map(point),[['entry.js',1,8,5],['entry.js',2,8,5]])
  assert.equal(errors[0].notes[0].text,'The JSON import assertion is here:')
  assert.deepEqual(point(errors[0].notes[0]),['entry.js',1,51,11])
  assert.equal(errors[0].notes[1].text,'You can either keep the import assertion and only use the "default" import, or you can remove the import assertion and use the "color" import.')
  const ts='import {color as Shade} from "./data.json" assert {type:"json"};let a: Shade'
  compile(ts,{}, {loader:{'.js':'ts'}})
})

test('asserted static JSON namespace reads are undefined without changing other bindings',async()=>{
  const source='import obj,{color} from "./data.json";\nimport * as ns from "./data.json" assert {type:"json"};\n'+
    'function read(ns){return ns.color}\nexport default [obj===ns.default,color,ns.color,ns["color"],read({color:4})]'
  for(const settings of [{},{metafile:true},{minify:true,logOverride:{'assert-type-json':'silent'}}]) {
    const result=compile(source,{},settings)
    const output=await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))
    assert.deepEqual(output.default,[true,'red',undefined,undefined,4])
    assert.deepEqual(result.warnings.map(w=>w.id),settings.minify?[]:['assert-type-json','assert-type-json'])
  }
  const {errors}=failure(source,{}, {logOverride:{'assert-type-json':'error'}})
  assert.equal(errors[0].text,'Non-default import "color" is undefined with a JSON import assertion')
  assert.deepEqual(point(errors[0]),['entry.js',4,42,5])
})

test('unsupported attributes point at the key or value including quotes and original escapes',()=>{
  const source='import "./data.json" with {\n  "méta": "x"\n};\nimport("./data.json",{with:{\n  "t\\u0079pe": "bad"\n}})'
  const {errors}=failure(source)
  assert.deepEqual(errors.map(point),[['entry.js',2,2,7],['entry.js',5,15,5]])
})

test('copy assets retain their own assertion while ordinary requests stay unasserted',()=>{
  const code=compile('import a from "./data.json";import b from "./data.json" assert {type:"json"};use(a,b)',
    {},{loader:{'.json':'copy'},assetNames:'[name]',outdir:'out'}).outputFiles.find(f=>f.path.endsWith('.js')).text
  assert.match(code,/import a from "\.\/data.json";/)
  assert.match(code,/import b from "\.\/data.json" assert \{ type: "json" \};/)
})

test('a plugin owns with-attributes, while legacy assertions still validate its loader',async()=>{
  const seen=[]
  const options=source=>({entryPoints:['root'],bundle:true,format:'esm',write:false,plugins:[{
    name:'virtual',setup(api) {
      api.onResolve({filter:/.*/},args=>({path:args.path,namespace:'mem'}))
      api.onLoad({filter:/.*/},args=>{
        if(args.path==='root')return {contents:source}
        seen.push(args.with)
        return {contents:'export default 17',loader:'js'}
      })
    }
  }]})
  const result=await build(options('import x from "item" with {type:"custom"};export default x'))
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))).default,17)
  await assert.rejects(build(options('import x from "item" assert {type:"json"};use(x)')),e=>{
    assert.equal(e.errors[0].text,'The file "mem:item" was loaded with the "js" loader')
    return true
  })
  assert.deepEqual(seen,[{type:'custom'},{}])
})

test('JSON namespace writes keep a valid assignment target and still fail in strict mode',async()=>{
  const src='import * as ns from "./data.json" assert {type:"json"};'+
    'export function update(){ns.color++} export function assign(){[ns.color]=["blue"]}'+
    'export function get(){return ns.default.color}'
  for(const options of [{},{metafile:true}]) {
    const result=compile(src,{},options)
    const m=await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))
    assert.throws(m.update,TypeError)
    assert.throws(m.assign,TypeError)
    assert.equal(m.get(),'red')
  }
})

test('JSON file diagnostics highlight the entire comment and the trailing comma',()=>{
  for(const [input,text,column,length] of [
    ['{\n  /*bad*/"a":1}','JSON does not support comments',2,7],
    ['{\n  "z":2 //bad\n}','JSON does not support comments',8,5],
    ['{\n  "a":1,\n}','JSON does not support trailing commas',7,1],
  ]) {
    const {errors:[error]}=failure('import "./data.json"',{'data.json':input})
    assert.equal(error.text,text)
    assert.deepEqual(point(error),['data.json',2,column,length])
  }
})

test('the legacy JSON assertion exception only covers static non-default properties',async()=>{
  const legacy='import * as ns from "./data.json" assert {"type":"json"};'
  const result=compile(legacy+'export function set(){ns["color"]=2}')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.text]),[
    ['assert-type-json','Non-default import "color" is undefined with a JSON import assertion']
  ])
  const m=await import('data:text/javascript,'+encodeURIComponent(result.outputFiles[0].text))
  assert.throws(m.set,TypeError)
  for(const [source,message] of [
    [legacy+'ns=2','Cannot assign to import "ns"'],
    [legacy+'ns.default=2','Cannot assign to import "default"'],
    [legacy+'ns[k]=2','Cannot assign to property on import "ns"'],
    ['import * as ns from "./data.json" with {type:"json"};ns.color=2','Cannot assign to import "color"'],
    [legacy+'import * as data from "./data.json";data.color=2','Cannot assign to import "color"']
  ]) assert.deepEqual(failure(source).errors.map(e=>e.text),[message])
})
