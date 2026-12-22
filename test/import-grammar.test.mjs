import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(src,options)=>transformSync(src,options).code
function reject(src,text,options){
  assert.throws(()=>print(src,options),error=>{
    assert.equal(error.errors[0].text,text,src)
    return true
  })
}

test('exported names are unique across declarations, aliases and re-exports',()=>{
  for(const [src,name,first,second] of [
    ['export {a as key, b as key};let a,b','key',13,23],
    ['export {a};export const {a}=obj','a',8,25],
    ['export {name};export function name(){}','name',8,30],
    ['export {C};export class C{}','C',8,24],
    ['export * as ns from "a";export {q as ns} from "b"','ns',12,37],
    ['export default 1;export default class {}','default',7,24],
    ['export {a as "k\\u0065y"};export {a as key};let a','key',13,38],
  ]){
    assert.throws(()=>print(src),error=>{
      const [e]=error.errors
      assert.equal(e.text,'Multiple exports with the same name "'+name+'"',src)
      assert.equal(e.location.column,second,src)
      assert.equal(e.notes[0].text,'The name "'+name+'" was originally exported here:')
      assert.equal(e.notes[0].location.column,first,src)
      return true
    })
  }
})

test('a default declaration does not export its local name twice, and type-only exports disappear',async()=>{
  const src='export {Point};export default class Point{}'
  const mod=await import('data:text/javascript,'+encodeURIComponent(print(src)))
  assert.equal(mod.Point,mod.default)
  assert.doesNotThrow(()=>print('export * from "a";export * from "b"'))
  const typed='type T=string; export {T as value}; export const value=42'
  const result=await import('data:text/javascript,'+encodeURIComponent(print(typed,{loader:'ts'})))
  assert.equal(result.value,42)
  assert.doesNotThrow(()=>print('export function f(n:number):number;export function f(n:number){return n}',{loader:'ts'}))
  reject('export {x as out};export {x as out};let x:number',
    'Multiple exports with the same name "out"',{loader:'ts'})
})

test('module aliases decode UTF-16 pairs and reject each unpaired surrogate',()=>{
  assert.equal(print('import {"\\uD800\\uDC00" as local} from "pkg"',{charset:'utf8'}),'import { 𐀀 as local } from "pkg";\n')
  assert.equal(print('export * as "\\u{20000}" from "pkg"',{charset:'utf8'}),'export * as 𠀀 from "pkg";\n')
  assert.equal(print('let n;export {n as "\\x61"}'),'let n;\nexport { n as a };\n')
  for(const [src,kind,code] of [
    ['import {"\\uD805" as v} from "pkg"','import','D805'],
    ['export {"\\uDC0A" as x} from "pkg"','export','DC0A'],
    ['export * as "n\\uDFFF" from "pkg"','export','DFFF'],
    ['let x;export {x as "\\uD800"}','export','D800'],
  ])reject(src,'This '+kind+' alias is invalid because it contains the unpaired Unicode surrogate U+'+code)
})

test('duplicate import keys compare decoded strings and retain both source positions',()=>{
  for(const [word,kind] of [['with','attribute'],['assert','assertion']]){
    const src='import "p" '+word+' {type:"x", "t\\u0079pe":"y"}'
    assert.throws(()=>print(src),e=>{
      const [error]=e.errors
      assert.equal(error.text,'Duplicate import '+kind+' "type"')
      assert.equal(error.location.column,src.indexOf('"t\\u'))
      assert.equal(error.notes[0].text,'The first "type" was here:')
      assert.equal(error.notes[0].location.column,src.indexOf('type'))
      return true
    })
    const single='import "p" '+word+' {"type":"json","a b":"x"}'
    assert.equal(print(single,{minifySyntax:true}),'import "p" '+word+' { type: "json", "a b": "x" };\n')
  }
})

test('static JS exports do not accept arbitrary expressions or TypeScript declarations',()=>{
  for(const [src,word] of [['export value from "p"','value'],['export enum E {}','enum'],['export interface I {}','interface'],
    ['export namespace N {}','namespace'],['export abstract class A {}','abstract'],['export declare class D {}','declare']]){
    reject(src,'Unexpected "'+word+'"')
  }
  reject('export async','Expected "function" but found end of file')
  reject('export async () => {}','Expected "function" but found "("')
})

test('dynamic import takes an assignment expression and at most one options object',()=>{
  reject('import()','Unexpected ")"')
  reject('import(...args)','Unexpected "..."')
  reject('new import("pkg")','Cannot use an "import" expression here without parentheses:')
  assert.throws(()=>print('import("pkg",{},3)'),SyntaxError)
  assert.doesNotThrow(()=>print('import("pkg", {with: attrs},)'))
  assert.doesNotThrow(()=>print('new (import("pkg"))'))
  assert.doesNotThrow(()=>print('api.import(...args)'))
})
