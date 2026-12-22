import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync, buildSync} from '../index.mjs'

const code = (source, options = {}) => transformSync(source, {treeShaking:true, minifySyntax:true, ...options}).code
const decl = 'function identity(x) {return x} function empty() {} '

test('inline calls discard only the result and retain argument order and thrown errors', () => {
  const result = code(decl + 'record(identity(1)); record(empty(record(2),record(3))); identity(record(4)); empty(record(5))')
  assert.doesNotMatch(result, /\b(?:identity|empty)\b/)
  const entries = []
  Function('record',result)(v => entries.push(v))
  assert.deepEqual(entries,[1,2,3,undefined,4,5])
  const abrupt = code(decl + 'empty(record(6), trouble(), record(7))')
  assert.throws(() => Function('record','trouble',abrupt)(x => entries.push(x), () => {throw Error('stop')}), /stop/)
  assert.deepEqual(entries,[1,2,3,undefined,4,5,6])
})

test('argument spread evaluates the iterator, including failures, exactly once', () => {
  const result = code(decl + 'record(empty(record(1),...items,record(3)))')
  const entries = []
  const items = {*[Symbol.iterator](){entries.push(2); yield 0}}
  Function('items','record',result)(items,x => entries.push(x))
  assert.deepEqual(entries,[1,2,3,undefined])
  assert.throws(() => Function('items','record',result)(null,x => entries.push(x)), TypeError)
  assert.deepEqual(entries,[1,2,3,undefined,1])
})

test('inline values do not acquire a method receiver or turn delete into a property deletion', () => {
  const result = code(decl + 'record(identity(obj.method)(), (empty(),obj.method)(), identity(obj.method)`x`, delete identity(obj.field))')
  assert.doesNotMatch(result,/\b(?:identity|empty)\b/)
  const entries = []
  const obj = {method(){'use strict';return this}, field:42}
  Function('obj','record',result)(obj,(...args) => entries.push(...args))
  assert.deepEqual(entries,[undefined,undefined,undefined,true])
  assert.equal(obj.field,42)
  const indirect = code(decl + 'record(identity(eval)("typeof privateBinding"),(empty(),eval)("typeof privateBinding"))')
  Function('record','privateBinding',indirect)((...args) => assert.deepEqual(args,['undefined','undefined']),42)
})

test('reassignment, parameters, default initializers, extra arguments and constructors remain observable', () => {
  for (const input of [
    decl + 'identity=record; identity(1)',
    decl + 'function test(identity){identity(1)} test(record)',
    'function empty(x=record(1)){} empty()',
    decl + 'identity(0, record(1))',
    decl + 'record(new empty() instanceof empty ? 1 : 0)',
  ]) {
    const entries = []
    Function('record',code(input))(x=>entries.push(x))
    assert.deepEqual(entries,[1])
  }
})

test('template pruning distinguishes inert interpolation from conversion hooks and TDZ', () => {
  const input = 'var ready; let a=`${ready ? 2 : 3n}`; let b=`${123}`; let c=`${obj}`;'
  const result = code(input,{minifySyntax:false})
  assert.equal(result, 'let c = `${obj}`;\n')
  let count = 0
  Function('obj', result)({[Symbol.toPrimitive]() {count++; return 1}})
  assert.equal(count,1)
  assert.throws(() => Function(code('let a=`${late ? 2 : 3}`; let late=1',{minifySyntax:false}))(), ReferenceError)
})

test('only direct immutable ESM exports propagate inline information to importers', () => {
  const build = source => buildSync({
    absWorkingDir:'/',entryPoints:['main.js'],bundle:true,minifySyntax:true,write:false,format:'esm',
    files:{'main.js':'import {take as pick, noop} from "./lib.js"; record(pick(9)); record(noop());','lib.js':source}
  }).outputFiles[0].text
  const library='export function take(x){return x} export function noop(){}'
  for (const changed of [false,true]) {
    const output=build(library + (changed ? '; take=()=>42' : ''))
    if (!changed) assert.doesNotMatch(output,/\b(?:take|pick|noop)\b/)
    const entries=[]
    Function('record',output)(x=>entries.push(x))
    assert.deepEqual(entries,[changed ? 42 : 9,undefined])
  }
})

test('return line breaks, grouping around constructors, direct eval and ASI survive inlining', () => {
  for (const [input,expected] of [
    ['function id(x){return\nx} record(id(3))', [undefined]],
    [decl+'var x=(empty(), make())\nrecord(typeof x)', ['function']],
    [decl+'new (empty(), make())()', []],
    [decl+'(eval)("empty=record"); empty(7)', [7]],
  ]) {
    const events=[]
    function make(){return class {}}
    Function('record','make',code(input))(x=>events.push(x), make)
    assert.deepEqual(events,expected)
  }
})
