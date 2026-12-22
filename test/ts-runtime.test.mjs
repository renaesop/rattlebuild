import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform,build } from '../index.mjs'

const ts={loader:'ts'}
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))
async function compile(input,minify=false){
  return load((await transform(input,{...ts,minify})).code)
}

test('numeric enum members auto-increment, evaluate constants and retain reverse mappings',async()=>{
  const src=`
    export enum Flags { None, Read=1 << 2, Write=Read << 1, Both=Flags.Read | Write, Later }
    export const enum Code { "ok"=10.5, more, negative=-1, next }
    export enum Flags { End=Both + 10 }
  `
  for(const minify of [false,true]){
    const {Flags:F,Code:C}=await compile(src,minify)
    assert.deepEqual([F.None,F.Read,F.Write,F.Both,F.Later,F.End],[0,4,8,12,13,22])
    assert.deepEqual([F[12],F[22],C.ok,C.more,C[11.5],C.negative,C.next],['Both','End',10.5,11.5,'more',-1,0])
  }
  assert.equal((await transform('enum Foo { A, B }',ts)).code,
    'var Foo = /* @__PURE__ */ ((Foo2) => {\n  Foo2[Foo2["A"] = 0] = "A";\n  Foo2[Foo2["B"] = 1] = "B";\n  return Foo2;\n})(Foo || {});\n')
})

test('string enums are one-way, computed initializers run once and in order',async()=>{
  const src=`
    export const log:string[]=[];
    const record=<T,>(n:T,label:string)=>{log.push(label);return n};
    export enum E { A='text', B=A, C=A+'!', D=record<number>(5,'a'), R=D+record(2,'b'), Q, N=3, Next }
    export enum Key { Key=4, Value=Key }
  `
  const {E,Key,log}=await compile(src)
  assert.deepEqual([E.A,E.B,E.C,E.text,E['text!']],['text','text','text!',undefined,undefined])
  assert.deepEqual([E.D,E.R,E.Q,E[7],E.Next,Key.Value],[5,7,undefined,'R',4,4])
  assert.deepEqual(log,['a','b'])
})

test('ambient, block and contextual enum syntax respects scope boundaries',async()=>{
  const src=`
    declare const enum Ambient { x }
    const module={enum:1,namespace:2};
    enum Value { A=10 }
    function local(){enum Value { A=2 }return Value.A}
    export const result=[Value.A,local(),module.enum,module.namespace,typeof Ambient];
  `
  assert.deepEqual((await compile(src)).result,[10,2,1,2,'undefined'])
  for(const [input,message] of [
    ['enum x { y z }','Expected "," after "y" in enum'],
    ['enum x { "a" = 0 "b" }','Expected "," before "b" in enum'],
    ['enum x { y = this }','Cannot use "this" here:'],
    ['enum x { y = await 1 }','"await" can only be used inside an "async" function'],
  ]) await assert.rejects(transform(input,ts),{name:'SyntaxError',message})
  await assert.rejects(transform('enum Color { Red }',{loader:'js'}),SyntaxError)
})

test('reopened namespaces expose live mutable values while keeping private variables local',async()=>{
  const src=`
    export namespace Counter {
      let step=2;
      export let value:number=3;
      export function add(){value+=step}
      export function echo(value:number){return value}
    }
    export namespace Counter { export const twice=value*2;export function read(){return value} }
  `
  const {Counter}=await compile(src)
  assert.deepEqual([Counter.value,Counter.twice,Counter.step,Counter.echo(9)],[3,6,undefined,9])
  Counter.value=40
  Counter.add()
  assert.equal(Counter.read(),42)
})

test('namespace merging reuses classes, functions, enums and dotted exports',async()=>{
  const src=`
    export class Service {}
    export namespace Service { export const value=41 }
    export function get(){return Service.value}
    export namespace get { export function inc(){return get()+1} }
    export enum E { A }
    export namespace E { export const name='letter' }
    export namespace A.B { export enum Level { Base=3,Next } }
    export module A { export namespace B { export const value=Level.Next } }
  `
  const {get,E,A}=await compile(src)
  assert.deepEqual([get.inc(),E.A,E.name,A.B.Level.Base,A.B.value],[42,0,'letter',3,4])
  assert.equal((await transform('namespace Empty { export type Id = string; export interface Shape {} }',ts)).code,'')
  for(const [input,message] of [
    ['namespace A { if (x) return }','A return statement cannot be used here:'],
    ['namespace A { () => this }','Cannot use "this" here:'],
    ['namespace A { await x }','"await" can only be used inside an "async" function'],
  ]) await assert.rejects(transform(input,ts),{name:'SyntaxError',message})
})

test('local bindings stay private when enum and namespace declarations share names',async()=>{
  const src=`
    enum Outer { A=3 }
    function number(){const A=7;enum Outer { B=A }return Outer.B}
    namespace N {
      export function read(){return value}
      export let value=2;
      export function local(){const value=42;return value}
    }
    namespace N { const value=40;export const sum=read()+value }
    export const result=[Outer.A,number(),N.local(),N.sum]
  `
  assert.deepEqual((await compile(src)).result,[3,7,42,42])
})

test('nested namespaces resolve outer exports and class fields keep their receiver',async()=>{
  const src=`
    namespace A {
      export let n=41;
      export namespace B {
        export class C { value=1; answer=this.value+n }
        export enum Label { Text='item'+1 }
      }
    }
    const B=A.B;
    export const result=[new B.C().answer,B.Label.Text,B.Label.item1]
  `
  assert.deepEqual((await compile(src)).result,[42,'item1',undefined])
  await assert.rejects(transform('namespace A { class C { [this] } }',ts),{message:'Cannot use "this" here:'})
})

test('exported enum and namespace values cross virtual module boundaries',async()=>{
  const result=await build({files:{
    'main.ts':'import { Level, N } from "./api"; export const answer=Level.B + N.value;',
    'api.ts':'export enum Level{A=40,B} export namespace N { export const value=1 }',
  },entryPoints:['main.ts'],bundle:true,treeShaking:true})
  assert.equal((await load(result.outputFiles[0].text)).answer,42)
})
