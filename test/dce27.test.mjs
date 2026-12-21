import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print = (source,options={}) => transformSync(source,options).code
const simplify = source => print(source,{minifySyntax:true})

function evaluate(source,expected) {
  for (const minifySyntax of [true,false]) for (const minifyWhitespace of [true,false]) {
    const result = print(source,{minifySyntax,minifyWhitespace})
    assert.deepEqual(Function(result)(),expected,result)
  }
}

test('known constructors get a pure annotation only for safe argument shapes',()=>{
  assert.equal(print('new Date(42)'),'/* @__PURE__ */ new Date(42);\n')
  assert.equal(print('new Date(flag?"now":"past")'),'/* @__PURE__ */ new Date(flag ? "now" : "past");\n')
  assert.equal(print('new Set([item])'),'/* @__PURE__ */ new Set([item]);\n')
  assert.equal(print('new Map([[k,v],[]])'),'/* @__PURE__ */ new Map([[k, v], []]);\n')
  assert.equal(print('new WeakSet(null)'),'/* @__PURE__ */ new WeakSet(null);\n')
  assert.equal(print('new WeakMap'),'/* @__PURE__ */ new WeakMap();\n')
  for(const input of ['new Date(x)','new Date(2n)','new Date(1,2)','new Map([entry])','new Map([,])',
    'new WeakSet([x])','new WeakMap([[]])','new Set(items)','new Set([x][0])','new Set().add(x)']) {
    assert.doesNotMatch(print(input),/__PURE__/,input)
  }
})

test('Object.create requires an object or null and RegExp.escape requires a string',()=>{
  assert.equal(print('Object.create(null)'),'/* @__PURE__ */ Object.create(null);\n')
  assert.equal(print('Object.create({})'),'/* @__PURE__ */ Object.create({});\n')
  assert.equal(print('RegExp.escape(`a${s}`)'),'/* @__PURE__ */ RegExp.escape(`a${s}`);\n')
  for(const input of ['Object.create(0)','Object.create(value)','Object.create(null,{})','RegExp.escape(x)',
    'RegExp.escape(x?"a":b)','RegExp.escape("x","y")','new Object.create(null)']) {
    assert.doesNotMatch(print(input),/__PURE__/,input)
  }
  assert.throws(Function(simplify('Object.create(3)')),TypeError)
})

test('discarding an allocation retains argument order and abrupt completions',()=>{
  assert.equal(simplify('new Date(0);new Set;new WeakSet([]);Object.create(null);'),'')
  assert.equal(simplify('new Set([first(),second()])'),'first(), second();\n')
  evaluate('let n=0;const obj={get x(){return ++n}};new Set([obj.x,obj.x]);return n',2)
  evaluate('let n=0;new Date({valueOf(){n++;return 1}});return n',1)
  evaluate('let n=0;let item={get 0(){n++;return 1},get 1(){n++;return 2}}; new Map([item]);return n',2)
  evaluate('let n=0;new Date(`${{toString(){n++;return "x"}}}`);return n',1)
  for(const input of ['new Map([1])','new WeakMap([[]])','new WeakSet([1])','new Date(1n)','new Date(Symbol())']) {
    assert.throws(Function(simplify(input)),TypeError,input)
  }
  assert.throws(Function(simplify('new Set([x]);let x')),ReferenceError)
  assert.throws(Function(simplify('new Date(missing?"a":"b")')),ReferenceError)
})

test('explicit writes, dynamic scopes, and shadowing disable intrinsic assumptions',()=>{
  for(const input of ['new Date(1);var Date','function f(Set){new Set([])}','function f({Map}){new Map([])}',
    'globalThis.Set=Other;new Set()','Date=Other;new Date(1)','Array.prototype[0]=x;new Map([[]])',
    'Object.create=other;Object.create({})','new Set;eval(source)','with(o){new Set([])}']) {
    assert.doesNotMatch(print(input),/__PURE__/,input)
  }
  evaluate('let count=0;function f(Date){new Date(1)} f(function(){count++});return count',1)
  evaluate('let n=0;let iterable={*[Symbol.iterator](){n++;yield 1}};new Set(iterable);return n',1)
  evaluate('let count=0;function f(Object){Object.create(null)}f({create(){count++}});return count',1)
  assert.throws(Function(simplify('new Date(1);let Date')),ReferenceError)
})

test('tree shaking prunes unused allocations and keeps live instances and throwing inputs',()=>{
  const options={treeShaking:true}
  const output=print('const dead=new Date(0);const keep=new Set([]);return keep.size',options)
  assert.doesNotMatch(output,/dead|new Date/)
  assert.equal(Function(output)(),0)
  const effects=print('let i=0;const dead=new Set([++i]);return i',options)
  assert.equal(Function(effects)(),1)
  assert.throws(Function(print('const x=new Map([0])',options)),TypeError)
})

test('removing an unused allocation cannot expose a new strict directive',()=>{
  const source='const unused=new Set();"use strict";return delete missing'
  assert.equal(Function(print(source,{treeShaking:true}))(),true)
})

test('a concise arrow keeps a sequence grouped and returns only its last value',()=>{
  assert.equal(simplify('const f=()=>{return 23}'),'const f = () => 23;\n')
  assert.equal(simplify('let f=()=>{hit();return x}'),'let f = () => (hit(), x);\n')
  evaluate('let n=0;const f=()=>{++n;return n+2};return [f(),n]',[3,1])
  evaluate('const f=()=>{return {x:5}};return f().x',5)
  evaluate('const f=()=>{return 4};return [f(),f()]',[4,4])
  assert.throws(Function(simplify('const f=()=>{return x};f();let x')),ReferenceError)
})

test('a constant branch may expose a final local update or a fresh literal read',()=>{
  assert.equal(simplify('function f(){let x=3;if(false)x++;return x}'),'function f() {\n  return 3;\n}\n')
  assert.equal(simplify('function f(){let x=3;if(true)x++;return x}'),'function f() {\n  let x = 3;\n  return x++, x;\n}\n')
  evaluate('function f(flag){let x=3;if(flag)x++;return x}return [f(true),f(false)]',[4,3])
  evaluate('function f(){let x=1;if(false)x++;return x}return f()',1)
})
