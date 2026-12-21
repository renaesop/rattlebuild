import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const options={supported:{'const-and-let':false},format:'cjs'}

test('a generated CommonJS binding respects const-and-let without relaxing source syntax',()=>{
  const {code}=transformSync('export default 42',options)
  assert.doesNotMatch(code,/\b(let|const)\b/)
  assert.equal(Function('module',code+';return module.exports.default')({}),42)
  assert.throws(()=>transformSync('export const value=42',options),/Transforming const/)
})

test('a virtual bundle can use live bindings without a lexical declaration',()=>{
  const files={'entry.js':'import {value} from "./dep";export var answer=value+2;export function inc(){answer++}',
    'dep.js':'export var value=40'}
  const {text}=buildSync({...options,files,entryPoints:['entry.js'],write:false}).outputFiles[0]
  assert.doesNotMatch(text,/\b(let|const)\b/)
  const api=Function('module',text+';return module.exports')({})
  assert.equal(api.answer,42)
  api.inc()
  assert.equal(api.answer,43)
})
