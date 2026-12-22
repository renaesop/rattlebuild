import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(main,files={},options={}){
  return buildSync({files:{'main.ts':main,...files},entryPoints:['main.ts'],bundle:true,write:false,format:'esm',minifySyntax:true,...options}).outputFiles[0].text
}
function run(code){
  const values=[]
  Function('send',code)((...args)=>values.push(args))
  return values
}

test('discarding an unused class can drop inert static blocks, including protected expressions',()=>{
  const main='class A{static{12;true}}class B{static{try{123}catch{}finally{0}}}class C{static{/* @__PURE__ */create(4)}}class D{static{send(9)}}'
  for(const minifySyntax of [true,false]){
    const code=bundle(main,{},{minifySyntax})
    assert.doesNotMatch(code,/var [ABC] =|create\(/)
    assert.deepEqual(run(code),[[9]])
    assert.throws(()=>run(bundle('class A{static{missing}}',{},{minifySyntax})),ReferenceError)
    const events=run(bundle('class A{static{try{bad()}catch{send(1)}finally{send(2)}}}',{},{minifySyntax}))
    assert.deepEqual(events,[[1],[2]])
    assert.deepEqual(run(bundle('function make(){}class A{static{/* @__PURE__ */make(send(7))}}',{},{minifySyntax})),[[7]])
    assert.throws(()=>run(bundle('class A{static{/* @__PURE__ */bad()}}',{},{minifySyntax,ignoreAnnotations:true})),ReferenceError)
  }
})

test('adjacent linked class declarations compact without moving class initialization',()=>{
  const code=bundle('class First{static{send(1)}}class Second{static{send(2)}}')
  assert.match(code,/}, Second = class/)
  assert.deepEqual(run(code),[[1],[2]])
  assert.throws(()=>run(bundle('class A{static{send(1);throw 2}}class B{static{send(3)}}')),e=>e===2)
})

test('linking computes arithmetic across immutable imports and enum members',()=>{
  const files={'sizes.ts':'export const a=2;export const b=4;export const c=8;export enum Caps { A=16,B=32,C=64 }'}
  const src='import {a,b,c,Caps as x} from "./sizes";send(a+b*c,~(~a&~b)&(b|c),~(~x.A&~x.B)&(x.B|x.C),x.A===x.B,b<a,b?1:2)'
  const code=bundle(src,files)
  assert.equal(code,'// main.ts\nsend(34, 4, 32, !1, !1, 1);\n')
  for(const minify of [false,true])assert.deepEqual(run(bundle(src,files,{minify})),[[34,4,32,false,false,1]])
})

test('linked strings preserve scope, short-circuiting and property names',()=>{
  const files={'strings.ts':'export const a="ab";export const b="cd";export enum Names { Key="key", Other="xy" }'}
  const src='import {a,b,Names} from "./strings";function local(a){return a+b}send(a+b,Names.Key+Names.Other,a<b,Names.Key||Names.Other,!a?"bad":"ok",local("X"))'
  const code=bundle(src,files)
  assert.match(code,/send\("abcd", "keyxy", !0, "key" \/\* Key \*\/, "ok"/)
  assert.deepEqual(run(code),[['abcd','keyxy',true,'key','ok','Xcd']])
})

test('computed object keys can be simplified while computed class keys keep their semantics',()=>{
  const src='import {n,k,Names} from "./keys";const value={[n]:n,[k]:k,[Names.Key]:Names.Key,[Names.Proto]:8};class X{[Names.Ctor](){return 4}}send(value[7],value.tag,value.foo,Object.hasOwn(value,"__proto__"),new X().constructor())'
  const code=bundle(src,{'keys.ts':'export const n=7;export const k="tag";export enum Names{Key="foo", Proto="__proto__", Ctor="constructor"}'})
  assert.match(code,/7: 7, tag: "tag", foo: "foo"/)
  assert.deepEqual(run(code),[[7,'tag','foo',true,4]])
})

test('linked literals retain observable reads, valid token boundaries and initialization order',()=>{
  const files={'vals.ts':'export const x=3;export const y="ab";export let change=1;export function inc(){change++}'}
  for(const minify of [false,true]){
    const code=bundle('import {x,y,change,inc} from "./vals";function f(x){return x}inc();send({x},f(12),change,x.toString(),y[0],5- -x,x**2)',files,{minify})
    assert.deepEqual(run(code),[[{x:3},12,2,'3','a',8,9]])
    const effect=bundle('import {x} from "./vals";send(x+1)',{'vals.ts':'send(1);export const x=5'},{minify})
    assert.deepEqual(run(effect),[[1],[6]])
  }
})

test('cycles, direct eval and exported bindings keep their original declarations',async()=>{
  const cycle={'values.ts':'import {read} from "./main"; read(); export const n=5'}
  for(const minify of [false,true]){
    const code=bundle('import {n} from "./values";export function read(){return n+1}',cycle,{minify})
    await assert.rejects(import('data:text/javascript,'+encodeURIComponent(code)),ReferenceError)
    const files={'vars.ts':'export const n=7'}
    const direct=bundle('import {n} from "./vars";send(eval("n"),n+1)',files,{minify})
    assert.deepEqual(run(direct),[[7,8]])
    const exported=bundle('export {n} from "./vars";import {n} from "./vars";export const twice=n+n',files,{minify})
    const result=await import('data:text/javascript,'+encodeURIComponent(exported))
    assert.deepEqual([result.n,result.twice],[7,14])
  }
})

test('link-time arithmetic keeps lexical boundaries, negative zero and UTF-8 offsets',()=>{
  for(const minify of [false,true]){
    const src='import {a,b} from "./nums";let n=6;send("🌿",n- -b,(a-b)**2,1/(-a*0),a+(b+1),b??a,b&&a,b||a,!(a===b))'
    const code=bundle(src,{'nums.ts':'export const a=1;export const b=2'},{minify})
    assert.deepEqual(run(code),[['🌿',8,1,-Infinity,4,2,1,2,true]])
  }
})
