import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const id='unsupported-require-call'
const message='Converting "require" to "esm" is currently not supported'
const convert=(input,options)=>transformSync(input,{format:'esm',sourcefile:'unit.js',...options})

test('literal require under ESM conversion is left in place with an original UTF-8 range',()=>{
  const source="let a='💡';\n  'é'; require('dep')"
  const {code,warnings}=convert(source)
  assert.match(code,/require\("dep"\)/)
  assert.equal(warnings.length,1)
  const w=warnings[0]
  assert.equal(w.id,id)
  assert.equal(w.text,message)
  const {file,line,column,length,lineText}=w.location
  assert.deepEqual([file,line,column,length,lineText],['unit.js',2,8,7,"  'é'; require('dep')"])
  assert.equal(convert("const {x}=require('x');require('y',)").warnings.length,2)
  assert.equal(convert("require('x')",{logOverride:{[id]:'silent'}}).warnings.length,0)
  assert.throws(()=>convert("require('x')",{logOverride:{[id]:'error'}}),e=>e.errors[0].id===id&&e.errors[0].text===message)
})

test('ESM conversion respects local bindings, handled errors, nested functions and unreachable branches',()=>{
  for(const src of [
    'function f(require){require("x")}',
    '{require("x"); let require}',
    'try { if (ok) require("x") } catch {}',
    'if (false) require("dead")',
    'try {} catch {require("x")}',
    'require(1);require(x);require("x","y");require.resolve("dep")',
    'new require("x");other.require("x")',
  ]) assert.deepEqual(convert(src).warnings,[],src)
  for(const src of [
    'try {function get(){return require("x")}} catch {}',
    'try {const get=()=>require("x")} catch {}',
    'try {throw 1} catch {require("x")}',
    '{const require=f;require("a")}require("b")',
  ]) assert.equal(convert(src).warnings.filter(w=>w.id===id).length,1,src)
})

test('implicit short circuits and grouped calls retain the correct warning site',()=>{
  for(const src of ['false && require("x")','1 ?? require("x")','true || require("x")',
    'new (require)("x")','import {require} from "local";require("x")']) {
    assert.deepEqual(convert(src).warnings.filter(w=>w.id===id),[],src)
  }
  for(const [src,columns] of [
    ['if(true) require("a");else require("b")',[9]],
    ['const x=true?require("a"):require("b")',[13]],
    ['const x=false?require("a"):require("b")',[27]],
    ['(require)(("a"))',[1]],
    ['require(x?"a":"b")',[0,0]],
    ['require(x?dynamic:"b")',[0]],
    ['require(x?("a","b"):other)',[]],
  ]) assert.deepEqual(convert(src).warnings.filter(w=>w.id===id).map(w=>w.location.column),columns,src)
})

test('Hiding or promoting a return warning preserves an explicit semicolon',()=>{
  const input='function f(){return\nwork()}'
  const key='semicolon-after-return'
  assert.equal(convert(input).warnings[0].id,key)
  assert.deepEqual(convert(input,{logOverride:{[key]:'silent'}}).warnings,[])
  assert.throws(()=>convert(input,{logOverride:{[key]:'error'}}),e=>e.errors[0].id===key)
  assert.deepEqual(convert('function f(){return;\nwork()}').warnings,[])
})

test('ESM build warns for a plain conversion and skips resolved bundle references',()=>{
  const options={bundle:false,entryPoints:['app.js'],files:{'app.js':'require("./lib")','lib.js':'module.exports=42'},format:'esm',write:false}
  const result=buildSync(options)
  assert.equal(result.warnings.length,1)
  assert.equal(result.warnings[0].location.file,'app.js')
  assert.equal(result.warnings[0].id,id)
  assert.deepEqual(buildSync({...options,bundle:true}).warnings,[])
  for(const format of ['cjs','iife',undefined]) assert.deepEqual(convert("require('dep')",{format}).warnings,[])
})
