import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const both={'import-attributes':false,'import-assertions':false}
const only={'import-assertions':false}
const emit=(source,supported)=>transformSync(source,{supported}).code

test('static attributes follow the feature selected by the keyword',()=>{
  const src='import "a" assert {type:"json"};export * from "b" with {flavor:"css"};'
  assert.equal(emit(src,only),'import "a";\nexport * from "b" with { flavor: "css" };\n')
  assert.equal(emit(src,{'import-attributes':false}),'import "a" assert { type: "json" };\nexport * from "b";\n')
  assert.equal(emit(src,both),'import "a";\nexport * from "b";\n')
  assert.equal(emit('import "a" assert {type:"json"}',both),'import "a";\n')
  assert.throws(()=>emit('import "a" with { type: value }',both),SyntaxError)
  assert.throws(()=>emit('import "a" with { x: "1", "x": "2" }',both),SyntaxError)
})

test('migration warnings for assertions refer to the original keyword',()=>{
  for(const source of ['import "m" assert {type:"json"}','import("m",{assert:{type:"json"}})','export * from "m" assert {type:"json"}']){
    const {warnings:[warning]}=transformSync(source,{supported:only,sourcefile:'a.js'})
    assert.equal(warning.id,'assert-to-with')
    assert.equal(warning.text,'The "assert" keyword is not supported in the configured target environment')
    assert.deepEqual([warning.location.file,warning.location.column,warning.location.length,warning.location.suggestion],
      ['a.js',source.indexOf('assert'),6,'with'])
    assert.deepEqual(warning.notes,[{location:null,text:'Did you mean to use "with" instead of "assert"?'}])
    assert.equal(transformSync(source,{supported:both}).warnings.length,0)
    assert.equal(transformSync(source,{supported:only,logOverride:{'assert-to-with':'silent'}}).warnings.length,0)
    assert.throws(()=>transformSync(source,{supported:only,logOverride:{'assert-to-with':'error'}}),/keyword is not supported/)
  }
})

test('dynamic import options are only discarded when safe and unsupported',()=>{
  const src='import(path(), {with:{type:"json"}});'
  assert.equal(emit(src,only),'import(path(), { with: { type: "json" } });\n')
  assert.equal(emit(src,both),'import(path());\n')
  assert.equal(emit('import((x,y),{assert:{a:1}},)',both),'import((x, y));\n')
  for(const input of ['work()','{with:{a:call()}}','{[sideEffect()]:1}','{...params}','{with:{x: missing}}']) {
    assert.throws(()=>emit('import("a",'+input+')',both),/arbitrary value as the second argument/)
  }
  assert.equal(emit('obj.import("x", side());',both),'obj.import("x", side());\n')
})

test('range-limited browser and Node import syntax respects explicit overrides',()=>{
  const src='import "x" with {type:"json"};'
  for (const target of ['node18.19','node19','node20.9','chrome122','safari17.1','es2020'])
    assert.equal(transformSync(src,{target}).code,'import "x";\n')
  for (const target of ['node18.20','node20.10','node22','chrome123','safari17.2'])
    assert.equal(transformSync(src,{target}).code,'import "x" with { type: "json" };\n')
  assert.equal(transformSync(src,{target:['node18.20','node19']}).code,'import "x";\n')
  assert.equal(transformSync(src,{target:'node19',supported:{'import-attributes':true}}).code,'import "x" with { type: "json" };\n')
  assert.equal(transformSync('import "x" assert {type:"json"}',{target:'node22'}).code,'import "x";\n')
})

test('conditional imports keep recognized attributes on both arms',()=>{
  const src='import(choose() ? "a" : "b", {with:{"kind":"json"}})'
  assert.equal(emit(src),'choose() ? import("a", { with: { "kind": "json" } }) : import("b", { with: { "kind": "json" } });\n')
  assert.equal(emit(src,both),'choose() ? import("a") : import("b");\n')
  assert.equal(transformSync(src,{minifySyntax:true}).code,
    'choose() ? import("a", { with: { kind: "json" } }) : import("b", { with: { kind: "json" } });\n')
  assert.equal(emit('import(x ? "y" : "z", {assert:{}})'),
    'x ? import("y", { assert: {} }) : import("z", { assert: {} });\n')
  assert.equal(emit('import(x ? "y" : "z", {with:{n:1}})',both),'import(x ? "y" : "z");\n')
  assert.equal(emit('import(x ? "y" : "z", getOptions())'),'import(x ? "y" : "z", getOptions());\n')
})

test('conditional import evaluates its test once and retains member access precedence',async()=>{
  const src='return import(pick() ? "data:text/javascript,export default 41" : "data:text/javascript,export default 42").then(m=>m.default)'
  const code=emit(src)
  assert.match(code,/\(pick\(\) \? import\(/)
  for (const select of [true,false]) {
    let calls=0
    assert.equal(await Function('pick',code)(()=>{calls++;return select}),select?41:42)
    assert.equal(calls,1)
  }
})
