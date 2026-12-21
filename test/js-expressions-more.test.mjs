import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed} from '../index.mjs'

const printed = async input => (await printParsed(input,{minifySyntax:true})).code

test('constant string subscripts select a single UTF-16 code unit only on reads', async()=>{
  assert.equal(await printed("a='abc'[2]"),'a = "c";\n')
  assert.equal(await printed("a='abc'[-0]"),'a = "a";\n')
  assert.equal(await printed("a='abc'[3]"),'a = "abc"[3];\n')
  assert.equal(await printed("a='abc'[-1]"),'a = "abc"[-1];\n')
  assert.equal(Function(await printed('return "🧀"[0]'))(),'\ud83e')
  assert.equal(Function(await printed('return "🧀"[1]'))(),'\uddc0')
  assert.equal(Function(await printed('return delete "abc"[0]'))(),false)
  assert.throws(Function(await printed('"use strict"; "abc"[0] = "x"')),TypeError)
  const src='let n=0; const s="abc"[n++];return [s,n]'
  assert.deepEqual(Function(await printed(src))(),['a',1])
})

test('template folding preserves substitutions, tag receivers and raw text', async()=>{
  assert.equal(await printed("_ = `a${'x'}b${y}c`"),'_ = `axb${y}c`;\n')
  assert.equal(await printed("_ = `a${x}b${'y'}c`"),'_ = `a${x}byc`;\n')
  assert.equal(await printed('(true && x.y)``'),'(0, x.y)``;\n')
  assert.equal(await printed('(1,x)``'),'x``;\n')
  const src='"use strict";const o={tag(t,x){return [this,t.raw[0],x]}};return (true&&o.tag)`a\\n${"X"}b`'
  assert.deepEqual(Function(await printed(src))(),[undefined,'a\\n','X'])
  assert.equal(Function(await printed('return `a${"$"}{x}b${"`"}`'))(),'a${x}b`')
  const withSymbol='const s=Symbol();return `a${"x"}${s}b`'
  assert.throws(Function(await printed(withSymbol)),TypeError)
})

test('commuting comparisons only moves an effect-free constant',async()=>{
  assert.equal(await printed('return void 0 === a'),'return a === void 0;\n')
  assert.equal(await printed('return void 0 != a'),'return a != null;\n')
  assert.equal(await printed('return a == void 0'),'return a == null;\n')
  assert.equal(await printed('return null !== a.b'),'return a.b !== null;\n')
  const src='let s=""; const o={get x(){s+="x"}}; const a=(void(s+="v"))===o.x; return [s,a]'
  assert.deepEqual(Function(await printed(src))(),['vx',true])
  const lookup='let n=0;const o={get x(){n++;return null}};return [null==o.x,n]'
  assert.deepEqual(Function(await printed(lookup))(),[true,1])
})

test('static member keys preserve references and noncanonical numeric names',async()=>{
  assert.equal(await printed('x["a"+"b"]'),'x.ab;\n')
  assert.equal(await printed('x?.["abc"]()'),'x?.abc();\n')
  assert.equal(await printed('x["-12"]'),'x[-12];\n')
  assert.equal(await printed('x["-0"]'),'x["-0"];\n')
  const src='const o={n:3,read(){return this.n},"01":7,"-0":9};return [o?.["read"](),o["01"],o["-0"]]'
  assert.deepEqual(Function(await printed(src))(),[3,7,9])
})

test('object spread drops inert inputs only and keeps accessors',async()=>{
  assert.equal(await printed('x={a,...123,b,...void 0,c}'),'x = { a, b, c };\n')
  assert.equal(await printed('x={a,...{b,c},d}'),'x = { a, b, c, d };\n')
  const src='let n=0;const o={...null,...{get x(){return ++n}},...void n++,...{__proto__:{y:3}},..."x"};return [o.x,n,o.y,o[0]]'
  assert.deepEqual(Function(await printed(src))(),[1,2,undefined,'x'])
  assert.throws(Function(await printed('const o={...void missing}')),ReferenceError)
})
