import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const ts=(source,options={})=>transformSync(source,{loader:'ts',treeShaking:true,...options}).code
const bundle=(source,options={})=>buildSync({
  files:{'entry.ts':source},entryPoints:['entry.ts'],format:'esm',bundle:true,write:false,...options
}).outputFiles[0].text
const execute=(source,options={})=>Function(ts(source,options))()
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('private constant enum declarations disappear only after their last object use is inlined',()=>{
  const source='enum Tag { Header=10, Footer, Text="item" } capture(Tag.Header,Tag["Footer"],Tag.Text)'
  assert.equal(ts(source),'capture(10 /* Header */, 11 /* Footer */, "item" /* Text */);\n')
  assert.equal(bundle(source),'// entry.ts\ncapture(10 /* Header */, 11 /* Footer */, "item" /* Text */);\n')
  assert.equal(ts(source,{minify:true}),'capture(10,11,"item");\n')
  for(const render of [ts,bundle]) assert.match(render(source,{treeShaking:false}),/var Tag = /)
})

test('merged enum declarations share their constants without stranding an initializer',()=>{
  const source='enum Sizes { Small=4 } enum Sizes { Large=Small*2 } capture(Sizes.Small,Sizes["Large"])'
  assert.equal(ts(source),'capture(4 /* Small */, 8 /* Large */);\n')
  assert.equal(bundle(source),'// entry.ts\ncapture(4 /* Small */, 8 /* Large */);\n')
  assert.equal(ts(source,{treeShaking:false}).match(/var Sizes\b/g)?.length,2)
  for(const minify of [false,true]){
    assert.deepEqual(execute('enum E{A=2} enum E{B=A+3} return [E.A,E.B,E[2],E[5]]',{minify}),[2,5,'A','B'])
    assert.deepEqual(execute('enum E{A=2} const before=E.B;enum E{B=5}return [before,E.B]',{minify}),[undefined,5])
    assert.deepEqual(execute('enum E{A=2} const a=E; enum E{B=5} a.A=6;return [E.A,E.B,E===a]',{minify}),[6,5,true])
  }
})

test('references in exported functions can precede a non-exported enum',async()=>{
  const source='export function first(){return E.A} enum E{A=9} export function last(){return E.A}'
  const output=bundle(source)
  assert.doesNotMatch(output,/var E\b/)
  const module=await load(output)
  assert.deepEqual([module.first(),module.last()],[9,9])
  for(const text of ['export enum E{A=9}', 'enum E{A=9} export {E}']){
    const api=await load(bundle(text))
    assert.equal(api.E.A,9)
    assert.equal(api.E[9],'A')
  }
})

test('reverse maps, optional access and mutating uses keep the runtime object',()=>{
  for(const minify of [false,true]){
    const opts={minify}
    assert.deepEqual(execute('enum E{A=7}return [E.A,E?.A,E?.["A"],E[7]]',opts),[7,7,7,'A'])
    assert.deepEqual(execute('enum E{A=7}const ptr=E;ptr.A++;return [E.A,ptr.A]',opts),[8,8])
    assert.deepEqual(execute('enum E{A=7}E.A=8;delete E.A;return [E.A,E[7]]',opts),[undefined,'A'])
    assert.equal(execute('enum E{A=7}let prop="A"; E[prop]=4;return E.A',opts),4)
    assert.equal(execute('enum E{A=7}function read(E){return E.A}return read({A:5})',opts),5)
    assert.throws(()=>execute('enum E{A=7}return E.A()',opts),TypeError)
    assert.equal(execute('enum E{A=7}const obj={E};obj.E.A=9;return E.A',opts),9)
    assert.equal(execute('enum E{A=7}enum E{A=8}return E.A',opts),8)
  }
})

test('dynamic scope and nonconstant initializers retain observable evaluation',()=>{
  for(const minify of [false,true]){
    const opts={minify}
    assert.equal(execute('enum E{A=7}eval("E.A=11");return E.A',opts),11)
    assert.equal(execute('enum E{A=7}with({E:{A:5}}){return E.A}',opts),5)
    assert.deepEqual(execute('let n=0;enum E{A=++n,B=++n}return [n,E.A,E.B]',opts),[2,1,2])
    assert.equal(execute('let n=0;enum E{A=++n}return n',opts),1)
    assert.throws(()=>execute('enum E{A=(()=>{throw Error("stop")})()}return 0',opts),/stop/)
    assert.equal(execute('enum E{A=7} "use strict";return (function(){return this!==undefined})()',opts),true)
  }
})

test('an enum and its merged namespace share an object without capturing each other’s unqualified names',()=>{
  for(const minify of [false,true]){
    const opts={minify}
    const first='const item=41;enum Box{item=3}namespace Box{export const values=[item,Box.item]}return Box.values'
    assert.deepEqual(execute(first,opts),[41,3])
    const second='const item=41;namespace Box{export const item=3}enum Box{copy=item}return [Box.item,Box.copy]'
    assert.deepEqual(execute(second,opts),[3,41])
    const nested='const item=41;namespace N{export enum E{item=3} export namespace E {export const a=item}}return N.E.a'
    assert.equal(execute(nested,opts),41)
    const sibling='enum Box{item=3}enum Box{copy=item}namespace Box{export const y=2}namespace Box{export const z=y}return [Box.copy,Box.z]'
    assert.deepEqual(execute(sibling,opts),[3,2])
    assert.throws(()=>execute('enum E{missing=3} namespace E{export const x=missing}return E.x',opts),ReferenceError)
  }
})
