import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const noGenerators={generator:false}
const noLexical={'const-and-let':false}
const print=(src,supported,loader='js')=>transformSync(src,{loader,supported}).code
function unsupported(src,supported,features,loader='js'){
  assert.throws(()=>print(src,supported,loader),error=>{
    assert.deepEqual(error.errors.map(e=>[e.location.column,e.text]),features.map(([at,feature])=>
      [at,'Transforming '+feature+' to the configured target environment is not supported yet']),src)
    return true
  })
}

test('generator declarations and methods mark the star, not the property name',()=>{
  for(const src of [
    'function* stream(){}','const stream=function*(){}','({*items(){}})',
    'class C{*items(){}}','class C{static *[key](){}}','class C{*#items(){}}',
    '({*async(){}})','async function* values(){}',
  ]){
    unsupported(src,noGenerators,[[src.indexOf('*'),'generator functions']])
    assert.doesNotThrow(()=>Function(print(src)))
  }
})

test('the generator flag leaves ordinary methods, operators and async functions intact',()=>{
  const src='const obj={async(){return 6},function:7};return obj.function * obj.async()'
  assert.equal(Function(print(src,noGenerators))(),42)
  for(const src of [
    'class C{async(){} function(){}}','async function f(){await task()}',
    'async function g(){for await(const x of items)use(x)}','const mul=(x,y)=>x*y',
    'import * as x from "pkg"','export * from "pkg"',
  ])assert.doesNotThrow(()=>print(src,noGenerators))
  assert.doesNotThrow(()=>print('function* f(){}',{generator:true}))
})

test('async lowering diagnoses its generator dependency and the loop separately',()=>{
  const unsupportedAsync={...noGenerators,'async-await':false}
  for(const src of ['async function f(){}','(async function(){})','({async m(){}})','class C{async f(){}}',
    'async x=>x','async()=>0']){
    unsupported(src,unsupportedAsync,[[src.indexOf('async'),'async functions']])
  }
  const src='async function f(){for await(x of xs);}'
  unsupported(src,{...unsupportedAsync,'for-await':false},[[0,'async functions'],[23,'for-await loops']])
  unsupported('async function* f(){}',{...noGenerators,'async-generator':false},[[0,'async generator functions']])
  assert.doesNotThrow(()=>print('const f=async=>async+1',unsupportedAsync))
  assert.doesNotThrow(()=>print(src,{...noGenerators,'for-await':false}))
})

test('const-and-let diagnoses user declarations and ignores names in expressions and types',()=>{
  for(const src of ['const x=1','let y;','export const x=1','for(const x of xs);','for(let i=0;i<n;i++);','{let [x]=a}']){
    const keyword=src.includes('const')?'const':'let'
    unsupported(src,noLexical,[[src.indexOf(keyword),keyword]])
  }
  unsupported('const value:number=42',noLexical,[[0,'const']],'ts')
  assert.doesNotThrow(()=>print('var o={const:1,let:2};o.const+o.let',noLexical))
  assert.doesNotThrow(()=>print('function f(let){return let+1}',noLexical))
  assert.doesNotThrow(()=>print('type T={const:number};declare const x:T;var y=x as const',noLexical,'ts'))
  assert.doesNotThrow(()=>print('const x=1;let y=x',{'const-and-let':true}))
})

test('TypeScript import assignments select var only for an unsupported generated lexical binding',()=>{
  const src='import x=require("pkg")'
  assert.equal(print(src,noLexical,'ts'),'var x = require("pkg");\n')
  assert.equal(print(src,undefined,'ts'),'const x = require("pkg");\n')
  const ns='namespace tools{import x=require("pkg");x}'
  assert.equal(print(ns,noLexical,'ts'),'var tools;\n((tools2) => {\n  var x = require("pkg");\n  x;\n})(tools || (tools = {}));\n')
  assert.match(print(ns,undefined,'ts'),/const x = require/)
  assert.equal(print('import root=box;import run=root.run;run()',noLexical,'ts'),
    'var root = box;\nvar run = root.run;\nrun();\n')
})

test('namespace-generated bindings remain separate from user declarations',()=>{
  const nested='namespace API{export namespace Inner{import x=require("pkg");export var value=x}}return API.Inner.value'
  const code=print(nested,noLexical,'ts')
  assert.doesNotMatch(code,/\b(?:let|const)\b/)
  assert.equal(Function('require',code)(key=>key==='pkg'?42:0),42)
  for(const keyword of ['let','const']){
    const src='namespace User{export '+keyword+' x=1}'
    unsupported(src,noLexical,[[src.indexOf(keyword),keyword]],'ts')
  }
  unsupported('import x=require("lib");const y=x',noLexical,[[24,'const']],'ts')
  assert.doesNotThrow(()=>print('namespace N{export declare const x:number}',noLexical,'ts'))
})

test('ES5 opt-ins apply to the source check and the final lowered code',()=>{
  const target='es5'
  const src='const start=40;let next=x=>x+1;function* values(){yield next(next(start))}return values().next().value'
  const {code}=transformSync(src,{target,supported:{generator:true,'const-and-let':true}})
  assert.doesNotMatch(code,/=>/)
  assert.equal(Function(code)(),42)
  assert.throws(()=>transformSync(src,{target,supported:{generator:true}}),/Transforming const/)
  assert.throws(()=>transformSync(src,{target,supported:{'const-and-let':true}}),/Transforming generator functions/)
  assert.throws(()=>transformSync('class C{} const x=1',{target}),error=>{
    assert.match(error.errors[0].text,/Transforming class syntax/)
    assert.match(error.errors[1].text,/Transforming const/)
    return true
  })
  const ordinary='var obj={function:21};return obj.function * 2'
  assert.equal(Function(transformSync(ordinary,{target}).code)(),42)
})
