import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const emit=(source,options={minifySyntax:true})=>transformSync(source,options).code

test('an assignment only reads the selected binding of a constant conditional',()=>{
  assert.equal(emit('x = 1 ? a : b'),'x = a;\n')
  assert.equal(emit('x = 0 ? a : b'),'x = b;\n')
  assert.equal(emit('x = 0 ? a : b',{}),'x = 0 ? a : b;\n')
  for(const minify of [false,true]){
    const options=minify?{minify}:{minifySyntax:true}
    const output=emit('let x; x=1?a:missing; return x',options)
    assert.equal(Function('a',output)(17),17)
    assert.throws(Function(emit('let x; x=0?a:missing; return x',options)),ReferenceError)
    const events=[]
    const code=emit('target.x=mark()?a:b',options)
    Function('target','mark','a','b',code)({set x(value){events.push(value)}},()=>{events.push(1);return false},2,3)
    assert.deepEqual(events,[1,3])
  }
})

test('creating an arrow for a conditional test does not execute its body',()=>{
  assert.equal(emit('(() => {}) ? a : b'),'a;\n')
  assert.throws(Function(emit('(()=>{throw 1})?missing:0')),ReferenceError)
  assert.equal(Function(emit('let x=0; (()=>{x++})?x:missing; return x'))(),0)
  assert.throws(Function(emit('(()=>{throw Error("called")})()?a:b')),/called/)
  assert.throws(Function(emit('let x; x=[missing]?a:b')),ReferenceError)
})

test('a discarded void zero can precede another read without erasing directives or statements',()=>{
  assert.equal(emit('let x; void 0; x',{}),'let x;\nx;\n')
  assert.equal(emit('let x; void x; x',{}),'let x;\nvoid x;\nx;\n')
  assert.equal(Function(emit('void 0;"use strict";return this',{})).call(null),globalThis)
  assert.throws(Function(emit('void missing; 0',{})),ReferenceError)
  assert.equal(Function(emit('let x=1;if(x)void 0;else x=2;return x',{}))(),1)
})
