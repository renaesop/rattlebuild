import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printBundle} from '../index.mjs'

const compile=(text,options={})=>transformSync(text,{loader:'ts',...options}).code
const run=(text,options)=>Function(compile(text,options))()

test('implicit TS define semantics install an own field even without an initializer',()=>{
  const source='class Item { value: number }'
  for(const target of [undefined,'es2022','esnext']){
    assert.equal(compile(source,{target}),'class Item {\n  value;\n}\n')
  }
  assert.equal(compile(source,{target:'es2021'}),`var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);
class Item {
  constructor() {
    __publicField(this, "value");
  }
}
`)
  for(const minify of [false,true]){
    const options={target:'es2021',minify}
    const body=source+'return Object.getOwnPropertyDescriptor(new Item,"value")'
    assert.deepEqual(run(body,options),{value:undefined,enumerable:true,configurable:true,writable:true})
    assert.equal(run(body,{...options,tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}),undefined)
    assert.deepEqual(run('const Object=1,__publicField=2,__defProp=3,__defNormalProp=4;'+source+
      'return [Object,__publicField,__defProp,__defNormalProp,({}).constructor.hasOwn(new Item,"value")]',options),[1,2,3,4,true])
  }
})

test('class define helpers bypass inherited setters and do not call a derived proxy set trap',()=>{
  for(const minify of [false,true]){
    const options={target:'es2021',minify}
    const source=`
      const events=[]
      class Parent { constructor(){return new Proxy({},{
        set(){events.push("set");return true},
        has(){events.push("has");return false},
        defineProperty(o,key,d){events.push("define");return Reflect.defineProperty(o,key,d)}
      })} }
      class Item extends Parent { number=42 }
      const item=new Item()
      return [events,item.number]
    `
    assert.deepEqual(run(source,options),[['define'],42])
    assert.equal(run('class A {x=7; set x(v){throw Error("setter")}} return new A().x',options),7)
    assert.equal(run('class A { __proto__=8 }return new A().__proto__',options),8)
  }
})

const numbers='const enum N { Missing=0/0, High=1/0, Low=-1/0 }'
test('const enum references inside with avoid shadowable non-finite global names',()=>{
  const body=`
    send(N.Missing,N.High,N.Low)
    with (env) {
      send(N.Missing,N.High,N.Low)
      send(1/N.Missing,1/N.High,1/N.Low)
    }
    send(N.High)
  `
  const code=compile(numbers+body)
  assert.match(code,/send\(NaN \/\* Missing \*\/, Infinity \/\* High \*\/, -Infinity \/\* Low \*\/\);/)
  assert.match(code,/send\(0 \/ 0 \/\* Missing \*\/, 1 \/ 0 \/\* High \*\/, -1 \/ 0 \/\* Low \*\/\);/)
  assert.match(code,/send\(1 \/ \(0 \/ 0\) \/\* Missing \*\/, 1 \/ \(1 \/ 0\) \/\* High \*\/, 1 \/ \(-1 \/ 0\) \/\* Low \*\/\);/)
  assert.match(code,/\}\nsend\(Infinity \/\* High \*\/\);/)
  for(const minify of [false,true]){
    const logs=[]
    Function('send','env',compile(numbers+body,{minify}))((...row)=>logs.push(row),{NaN:3,Infinity:4})
    assert.deepEqual(logs,[[NaN,Infinity,-Infinity],[NaN,Infinity,-Infinity],[NaN,0,-0],[Infinity]])
  }
})

test('non-finite enum constants survive lexical shadows, coercion, and nested with scopes',()=>{
  for(const minify of [false,true]){
    const code=`
      function get(NaN,Infinity) {
        ${numbers}
        const obj=N
        return [N.Missing,N.High,N.Low,obj.High,obj.Low]
      }
      return get(5,6)
    `
    assert.deepEqual(run(code,{minify}),[NaN,Infinity,-Infinity,Infinity,-Infinity])
    assert.deepEqual(run(numbers+'with({Infinity:7}){with({NaN:8})return [N.High**2, -N.Low, typeof N.Missing, N.High.toString(), 3%N.High]}',{minify}),[Infinity,Infinity,'number','Infinity',3])
    assert.deepEqual(run('with({Infinity:2,NaN:4}){'+numbers+'return [N.Missing,N.High,N.Low]}',{minify}),[NaN,Infinity,-Infinity])
    assert.equal(run('enum E{A=1}with({E:{A:8}})return E.A',{minify}),8)
    assert.equal(run('const enum E{A=1}eval("E.A=9");return E.A',{minify}),9)
    assert.throws(()=>compile('"use strict";'+numbers+'with(x)send(N.High)',{minify}),/With statements cannot be used in strict mode/)
  }
})

const loadModule=code=>import('data:text/javascript,'+encodeURIComponent(code))
test('a bare TS default referring only to a type is removed in either declaration order',async()=>{
  for(const declaration of [
    'interface Shape {}','export interface Shape {}','declare interface Shape {}',
    'type Shape = number;','export type Shape = string;',
    'namespace Shape {export interface Options {}}',
    'export namespace Shape {export type Mode = number}',
    'import type Shape from "types";','import type {Shape} from "types";',
    'import {type Item as Shape} from "types";'
  ]) {
    for(const source of [declaration+' export default Shape;', 'export default Shape; '+declaration]){
      const code=compile(source+' export const answer=42')
      assert.equal(code,'export const answer = 42;\n',source)
      const mod=await loadModule(code)
      assert.equal(mod.answer,42)
      assert.equal('default' in mod,false)
    }
  }
})

test('default export resolution preserves merged values, ambient values and free identifiers',async()=>{
  for(const minify of [false,true]){
    for(const source of [
      'interface Shape{} const Shape={x:42};',
      'interface Shape{} class Shape{static x=42}',
      'namespace Shape{export type Tag=number} namespace Shape{export const x=42}',
      'type Shape=string; if(true){var Shape={x:42}}',
      'import type {Shape} from "types"; const Shape={x:42};'
    ]){
      const mod=await loadModule(compile(source+'export default Shape',{minify}))
      assert.equal(mod.default.x,42)
    }
    const mod=await loadModule(compile('interface Shape{} export default typeof Shape',{minify}))
    assert.equal(mod.default,'undefined')
  }
  for(const source of ['if(true){interface Shape{}}','declare class Shape {}',
    'declare let Shape:number;','type Shape=number; declare const Shape:number;',
    'interface Shape{} declare function Shape():void;']){
    assert.match(compile(source+'export default Shape'),/export default Shape;/)
  }
  assert.match(compile('import {Shape} from "items"; interface Shape{} export default Shape'),/export default Shape;/)
  assert.throws(()=>compile('interface Shape{} const Shape=1; export default Shape;export default 2'),/Multiple exports/)
})

test('erasing a type default keeps later import and re-export links intact',async()=>{
  const files={
    '/entry.ts':'import {answer} from "./shape"; export const result=answer+2',
    '/shape.ts':'export default Shape; import {n} from "./num"; type Shape=number;export {n as answer}',
    '/num.ts':'export const n=40'
  }
  for(const minify of [false,true]){
    const opts={files,entryPoints:['/entry.ts'],bundle:true,format:'esm',write:false,minify}
    const code=printBundle(opts).outputFiles[0].text
    assert.equal((await loadModule(code)).result,42)
    const invalid={...files,'/entry.ts':'import Shape from "./shape"; export const result=Shape'}
    assert.throws(()=>printBundle({...opts,files:invalid}),/Missing export default in \/shape\.ts/)
  }
})

test('erasable TS wrappers preserve default type lookup without erasing calls or sequences',async()=>{
  for(const expr of ['(Shape)','Shape!','Shape as number','(<number>Shape)','(Shape satisfies unknown)','((Shape as number)!)']){
    assert.equal(compile('type Shape=number; export default '+expr+'; export const id=7'),'export const id = 7;\n')
  }
  assert.equal(compile('declare namespace Shape{type X=number} export default Shape;'),'')
  for(const minify of [false,true]){
    const code=compile('type Shape=number; export let hits=0; export default (hits++, typeof Shape)',{minify})
    const mod=await loadModule(code)
    assert.equal(mod.hits,1)
    assert.equal(mod.default,'undefined')
    await assert.rejects(loadModule(compile('type Shape=number; export default Shape()',{minify})),ReferenceError)
  }
})
