import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const emit=(s,minifySyntax=false)=>transformSync(s,{minifySyntax}).code

test('discarded logical expressions omit unreachable calls while retaining live values',()=>{
  for(const expr of ['false && call()','1 || call()','0 && (()=>{})','true || (()=>{})']){
    assert.equal(emit('before();'+expr+';after()'),'before();\nafter();\n')
  }
  assert.equal(emit('start();false && task();(()=>{})()'),
    'start();\n/* @__PURE__ */ (() => {\n})();\n')
  for(const min of [false,true]) {
    const code=emit('let count=0; 0 && count++;1 && count++; 1 || count++;0 || count++;return [count, 1 || count++, 0 && count++]',min)
    assert.deepEqual(Function(code)(),[2,1,0])
    const next=emit('0 && never();"use strict";return this',min)
    assert.equal(Function(next).call(null),globalThis)
  }
})

test('constant conditional statements drop a selected literal, never a required effect',()=>{
  for(const expr of ['1 ? 2 : ()=>{}','0 ? ()=>{} : 2','if (1) 2; else ()=>{}','if (0) ()=>{}; else 2']){
    assert.equal(emit('before();'+expr,true),'before();\n')
  }
  const events=[]
  const code=emit('true?mark(1):0;false?2:mark(3);false?0:flag?mark(4):5;if(1) mark(6);else 7; return true ? 42 : mark(8)',true)
  assert.equal(Function('mark','flag',code)(n=>events.push(n),true),42)
  assert.deepEqual(events,[1,3,4,6])
  assert.throws(Function(emit('false ? 1 : missing',true)),ReferenceError)
  assert.equal(Function(emit('if(1)0;else var never=3;return never',true))(),undefined)
})
