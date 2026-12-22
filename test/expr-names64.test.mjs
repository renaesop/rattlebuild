import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const emit=(source,opts={})=>transformSync(source,{minifySyntax:true,...opts}).code

test('unused expression names can be removed after dead branches disappear',()=>{
  assert.equal(emit('task = function Internal() { if (0) return Internal }'),'task = function() {\n};\n')
  assert.equal(emit('task = class Internal { run() { if (0) return Internal } }'),
    'task = class {\n  run() {\n  }\n};\n')
  assert.equal(emit('const task = function Internal() {}'),'const task = function() {\n};\n')
  assert.equal(emit('const Task = class Internal {}'),'const Task = class {\n};\n')
})

test('name elision respects keepNames, declarations and syntax settings',()=>{
  const source='let a=function Inner(){};let b=class Named{};return [a.name,b.name]'
  assert.deepEqual(Function(emit(source))(),['a','b'])
  for(const opts of [{minifySyntax:false},{keepNames:true},{keepNames:true,minify:true}]){
    assert.deepEqual(Function(emit(source,opts))(),['Inner','Named'])
  }
  assert.equal(emit('class Public{}'),'class Public {\n}\n')
  assert.equal(emit('function external(){}'),'function external() {\n}\n')
})

test('recursive calls and class self references retain their original binding',()=>{
  for(const minifyWhitespace of [true,false]){
    const run=source=>Function(emit(source,{minifyWhitespace}))()
    assert.equal(run('let f=function next(n){return n?next(n-1)+2:3};return f(2)'),7)
    assert.equal(run('let f=function Inner(x=Inner){return x};return f()===f'),true)
    assert.equal(run('let X=class Box { f(){return ()=>Box} };return new X().f()()===X'),true)
    assert.throws(()=>run('let X=class Box extends Box {}'),ReferenceError)
    assert.equal(run('let X=class Box { static saved=this.name };return X.saved'),'Box')
  }
})

test('eval, escaped identifiers and assignment to the inner binding prevent removal',()=>{
  const run=source=>Function(emit(source))()
  assert.equal(run('let x=function Inner(){return eval("Inner")};return x()===x'),true)
  assert.equal(run('let X=class Box { f(){return eval("Box")} };return new X().f()===X'),true)
  assert.equal(run('let x=function Inner(){return \\u0049nner};return x()===x'),true)
  assert.throws(()=>run('let f=function Inner(){ "use strict";Inner=0 };f()'),TypeError)
})
