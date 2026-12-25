import {runInNewContext} from 'node:vm'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const emit=(src,minifyWhitespace=false)=>transformSync(src,{minifySyntax:true,minifyWhitespace}).code
const evaluate=(src,...args)=>[false,true].map(compact=>Function('input','other',emit(src,compact))(...args))

test('discarded literals in nested arithmetic keep operand comments and required parentheses',()=>{
  const input='result = (0, /*product*/ (0, /*sum*/ (0, /*test*/ 2 < 1) + 5) * 3)'
  const pretty=emit(input)
  assert.equal(pretty,'result = /*product*/\n/*sum*/\n(/*test*/\n!1 + 5) * 3;\n')
  assert.equal(emit(input,true),'result=(!1+5)*3;\n')
  assert.deepEqual(evaluate('var result;'+input+';return result'),[15,15])
  assert.deepEqual(evaluate('let result=(0,input+1)*3;return result',4),[15,15])
  assert.deepEqual(evaluate('let result=7-(0,input-1);return result',4),[4,4])
})

test('commas preserve indirect calls, getters, deletion, typeof and inferred names',()=>{
  const obj={call(){'use strict';return this===undefined}}
  assert.deepEqual(evaluate('return (0,input.call)()',obj),[true,true])
  assert.deepEqual(evaluate('return (0,input.call)?.()',obj),[true,true])
  assert.deepEqual(evaluate('return (0,input.call)`word`',obj),[true,true])
  assert.deepEqual(evaluate('const localOnly=9;return (0,eval)("typeof localOnly")'),['undefined','undefined'])
  assert.deepEqual(evaluate('const fn=(0,function(){});return fn.name'),['',''])
  assert.deepEqual(evaluate('return delete (0,input.value)',{value:3}),[true,true])
  for(const compact of [false,true]){
    assert.throws(Function(emit('return typeof (0,unresolved)',compact)),ReferenceError)
    assert.throws(Function(emit('return (0,key+1);let key=4',compact)),ReferenceError)
    let reads=0
    const target={get value(){reads++;return 1}}
    assert.equal(Function('input',emit('return delete (0,input.value)',compact))(target),true)
    assert.equal(reads,1)
    assert.ok(Object.hasOwn(target,'value'))
  }
})

test('omitting an inert prefix does not skip effects or reorder coercion',()=>{
  for(const compact of [false,true]){
    const events=[]
    const left={valueOf(){events.push('coerce');return 2}}
    const result=Function('x','record',emit('const result=(record("before"),(0,x+record("rhs"))*2);return result',compact))
      (left,label=>{events.push(label);return 5})
    assert.equal(result,14)
    assert.deepEqual(events,['before','rhs','coerce'])
    const code=emit('function calc(){return (0, // bridge\n 1+input())}return calc()',compact)
    assert.equal(Function('input',code)(()=>8),9)
    assert.throws(Function(emit('return (0,1n+2)',compact)),TypeError)
  }
})

test('JSX in a plain JS expression reports the tag location and the supported loader settings',()=>{
  for(const tag of ['<Panel/>','<UI.Panel text="ok"/>','<Panel>text</Panel>','<>text</>']){
    const source='// view\nconst π = '+tag
    assert.throws(()=>transformSync(source,{loader:'js',sourcefile:'view.js'}),error=>{
      assert.ok(error instanceof SyntaxError)
      const item=error.errors?.[0]
      assert.equal(item?.text,'The JSX syntax extension is not currently enabled')
      assert.deepEqual([item.location.file,item.location.line,item.location.column,item.location.length],['view.js',2,11,1])
      assert.deepEqual(item.notes,[{text:'The esbuild loader for this file is currently set to "js" but it must be set to "jsx" to be able to parse JSX syntax. You can use "loader: { \'.js\': \'jsx\' }" to do that.',location:null}])
      return true
    })
    assert.doesNotThrow(()=>transformSync(source,{loader:'jsx'}))
  }
  assert.equal(transformSync('let less=a<b && c>d').code,'let less = a < b && c > d;\n')
  assert.equal(transformSync('const n = <number>x',{loader:'ts'}).code,'const n = x;\n')
  assert.throws(()=>transformSync('let x = < 2'),/Unexpected "<"/)
  assert.throws(()=>transformSync('const x = /unfinished'),/Unterminated regular expression/)
})

test('discarding comma prefixes preserves inline and extracted legal comments',()=>{
  const source='x=(0,/*! keep */1+f())'
  assert.equal(emit(source,true),'x=/*! keep */1+f();\n')
  const r=transformSync(source,{minifySyntax:true,minifyWhitespace:true,legalComments:'external'})
  assert.equal(r.legalComments,'/*! keep */\n')
  assert.doesNotMatch(r.code,/keep/)
  assert.equal(Function('f','let x;'+r.code+'return x')(()=>2),3)
})

test('coercions keep authored RegExp flags and user-defined string conversions',()=>{
  const call='capture(""+/item/ig,/item/ig+"",/item/ig.toString())'
  for(const compact of [false,true]){
    const values=[]
    const capture=(...items)=>values.push(items)
    runInNewContext(emit(call,compact),{capture})
    runInNewContext(emit('RegExp.prototype.toString=()=>"custom";'+call,compact),{capture})
    assert.deepEqual(values,[['/item/ig','/item/ig','/item/ig'],['custom','custom','custom']])
  }
})

test('discarded computed keys and concatenations use esbuild string coercion order',()=>{
  for(const compact of [false,true]){
    const log=[]
    const key={[Symbol.toPrimitive](hint){log.push(hint);return 'key'}}
    const left={[Symbol.toPrimitive](hint){log.push(hint);return 3}}
    const code=emit('({a:1,[key]:2,b:3});(left+"")+(read()+"")',compact)
    Function('key','left','read',code)(key,left,()=>{log.push('right');return 4})
    assert.deepEqual(log,['default','right','default'])
    assert.throws(()=>Function('key',code)(Symbol('key')),TypeError)
  }
})

test('minified async arrow expressions assimilate their final call results',()=>{
  for(const compact of [false,true]){
    const calls=[]
    const result={get then(){calls.push('getter')}}
    const code=emit('(async()=>{read()})();(async()=>{let fn=read;fn()})()',compact)
    Function('read',code)(()=>{calls.push('read');return result})
    assert.deepEqual(calls,['read','getter','read','getter'])
  }
})
