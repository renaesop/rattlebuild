import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

// These are trusted fixtures only. The expected keys and event lists are
// specified independently of the compiler and its printer.
async function check(source,expected){
  for(const minify of [false,true]){
    const {code}=transformSync(source,{target:'es2015',minify})
    const mod=await import('data:text/javascript,'+encodeURIComponent(code))
    assert.deepEqual(mod.result,expected,code)
  }
}

test('class helper intrinsics do not read a shadowed globalThis',async()=>{
  await check('class globalThis {static answer=42} export const result=globalThis.answer',42)
  await check('class C{static x=1} let globalThis; export const result=C.x',1)
  await check('function make(globalThis){class C{static #x=42;static get(){return this.#x}}return C.get()}export const result=make(1)',42)
  await check('const read=globalThis=>class{static n=42};export const result=read(null).n',42)
  await check('class Symbol{static value=globalThis.Math.abs(-42)}export const result=Symbol.value',42)
})

test('numeric object and field names use the canonical property key',async()=>{
  await check('const o={1e4:class{static observed=this.name},0x1f:class{static observed=this.name}};'+
    'export const result=[o[10000].observed,o[31].observed]',['10000','31'])
  await check('class Outer{static .5=class{static observed=this.name}}export const result=Outer[0.5].observed','0.5')
  await check('const o={"1e4":class{static observed=this.name}};export const result=o["1e4"].observed','1e4')
})

test('computed literal keys name classes before static execution',async()=>{
  await check('const o={["slot"]:class{static observed=this.name},[1e4]:class{static observed=this.name},'+
    '["__proto__"]:class{static observed=this.name}};'+
    'export const result=[o.slot.observed,o[10000].observed,o.__proto__.observed,Object.getPrototypeOf(o)===Object.prototype]',
    ['slot','10000','__proto__',true])
  await check('const o={[true]:class{static value=this.name},[null]:class{static value=this.name}};'+
    'export const result=[o.true.value,o.null.value]',['true','null'])
  await check('const o={["slot"]:class Named{static observed=this.name}};export const result=o.slot.observed','Named')
})

test('a throwing computed key aborts every static initializer and a throwing block aborts later fields',async()=>{
  await check('const events=[];const fail=()=>{events.push("key");throw 42};'+
    'try{class A{static a=events.push("field");static [fail()]=events.push("late")}}catch(e){events.push(e)}'+
    'try{class B{static{events.push(this.name);throw 7}static next=events.push("late")}}catch(e){events.push(e)}'+
    'export const result=events',['key',42,'B',7])
})
