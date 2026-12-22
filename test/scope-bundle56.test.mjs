import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

const options=(source,extra={})=>({files:{'main.ts':source},entryPoints:['main.ts'],
  bundle:true,format:'esm',write:false,...extra})
const code=(source,extra)=>buildSync(options(source,extra)).outputFiles[0].text
const load=source=>import('data:text/javascript,'+encodeURIComponent(source))

test('an unrelated hoisted declaration does not prevent class expression output',()=>{
  const source='function noop(){} class Item{} show(noop,Item)'
  const expected='// main.ts\nfunction noop() {\n}\nvar Item = class {\n};\nshow(noop, Item);\n'
  assert.equal(printBundle(options(source)).outputFiles[0].text,expected)
  assert.equal(code(source),expected)
  let result
  Function('show',code(source))((f,C)=>result=[f(),C.name,new C() instanceof C])
  assert.deepEqual(result,[undefined,'Item',true])
})

test('class reads through later hoisted functions and immutable inner names keep their semantics',async()=>{
  for(const src of [
    'read();class Item{}function read(){return Item}',
    'read();class Item{}function read(value=Item){return value}',
    'function read(){return Item}read();class Item{}',
    'first();class Item{}function first(){return second()} function second(){return Item}',
    'function unrelated(){} class Item extends Item{} export {Item,unrelated}',
  ]) await assert.rejects(load(code(src)),ReferenceError,src)
  const m=await load(code('export function f(){} class Item {static get(){return Item}} export const before=Item;Item=null'))
  assert.equal(m.before.get(),m.before)
})

test('an isolated sloppy script uses the IIFE printer and retains with lookup',()=>{
  const src='with (box) show(value); show(value)'
  const opts={format:'iife',tsconfigRaw:{compilerOptions:{alwaysStrict:false}}}
  const text=code(src,opts)
  assert.equal(text,'(() => {\n  // main.ts\n  with (box) show(value);\n  show(value);\n})();\n')
  const result=[]
  Function('box','show','value',text)({value:3,show(value){result.push([this.value,value])}},v=>result.push(v),5)
  assert.deepEqual(result,[[3,3],5])
  assert.throws(()=>code(src,{format:'iife',tsconfigRaw:{compilerOptions:{alwaysStrict:true}}}),/strict mode/)
  assert.throws(()=>code('export {};'+src,opts),/With statements cannot be used in an ECMAScript module/)
  const literal=code('with (box) show(`line one\nline two`)',opts)
  Function('box','show',literal)({},v=>result.push(v))
  assert.equal(result[2],'line one\nline two')
})
