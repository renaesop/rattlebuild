import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const run=(src,minify=false,target='es2016')=>Function(transformSync(src,{target,minify}).code)()
const base='let log=[];class Base{get n(){log.push("get",this.v);return this.v}set n(v){log.push("set",v);this.v=v}}'

test('compound super operations preserve prefix and postfix values and the original receiver',async()=>{
  const src=base+'class C extends Base{async run(){this.v=1;const a=super.n++;const b=++super.n;const c=super.n+=await 4;return [a,b,c,this.v,log]}}return new C().run()'
  for(const minify of [false,true])assert.deepEqual(await run(src,minify),[1,3,7,7,['get',1,'set',2,'get',2,'set',3,'get',3,'set',7]])
})

test('super keys and values suspend in order and rejection skips the write',async()=>{
  const src=base+'class C extends Base{async run(key){const k=async()=>{log.push("k");return key};const v=async n=>{log.push("v",n);return n};super[await k()]=await v(1);super[await k()]+=await v(2);try{super.n+=await Promise.reject("failed")}catch(e){log.push(e)}return [this.v,log]}}return new C().run({toString(){log.push("cast");return "n"}})'
  for(const minify of [false,true])assert.deepEqual(await run(src,minify),[3,['k','v',1,'cast','set',1,'k','cast','get',1,'v',2,'cast','set',3,'get',3,'failed']])
})

test('destructuring, loop bindings, arrow closures and static fields retain their home object',async()=>{
  const src=base+'class C extends Base{async run(){[super.n]=[await 3];({value:super.n}={value:4});for(super.n of [5,6]){}const set=async n=>super.n=await n;await set(7);return [this.v,log]}}return new C().run()'
  const stat='class B{static set n(v){this.saved=v}}class D extends B{static setValue=async n=>super.n=await n}const fn=D.setValue;return fn(8).then(v=>[v,D.saved,B.saved])'
  for(const minify of [false,true]){
    assert.deepEqual(await run(src,minify),[7,['set',3,'set',4,'set',5,'set',6,'set',7]])
    assert.deepEqual(await run(stat,minify),[8,8,undefined])
  }
})

test('super writes use strict assignment and short circuit the right side',async()=>{
  const src=base+'class C extends Base{async run(){this.v=2;let a=super.n||=await bad();let b=super.n&&=await 3;let c=super.n??=await bad();return [a,b,c,log]}}return new C().run()'
  for(const minify of [false,true]){
    assert.deepEqual(await run(src,minify),[2,3,3,['get',2,'get',2,'set',3,'get',3]])
    await assert.rejects(run('class B{get n(){return 1}}class D extends B{async run(){super.n=await 9}}return new D().run()',minify),TypeError)
  }
})

test('grouping, optional calls and tagged templates preserve the receiver across suspension',async()=>{
  const src='let log=[];class A{get value(){log.push("get");return function(v){return this.x+v}}tag(s,n){return this.x+s[0]+n}}class B extends A{async go(){let arg=async()=>{log.push("arg");return 2};this.x=40;return [(super.value)(await arg()),(super["value"])?.(await arg()),super.tag`-${await 3}`,super.none?.(await arg()),super.none?.missing,log]}}return new B().go()'
  for(const minify of [false,true])assert.deepEqual(await run(src,minify),[42,42,"40-3",undefined,undefined,['get','arg','get','arg']])
})

test('updates to a result property keep the super call and its receiver intact',async()=>{
  const src='class A{data(){return this.box}get C(){return class { constructor(v){this.v=v} }}}class B extends A{async f(){this.box={value:40};const c=new super.C(await 7);const x=++super.data().value;const y=super.data().value++;return [x,y,this.box.value,c.v]}}return new B().f()'
  for(const minify of [false,true])assert.deepEqual(await run(src,minify),[41,41,42,7])
})

test('borrowed async methods preserve this through suspended arguments and independent calls',async()=>{
  const src='class A{get fn(){return function(n){return this.x+n}}}class B extends A{async f(p){return super.fn(await p)}}return B.prototype.f'
  for(const minify of [false,true]){
    const f=run(src,minify)
    let resolve
    const later=f.call({x:10},new Promise(r=>resolve=r))
    assert.equal(await f.call({x:2},3),5)
    resolve(8)
    assert.equal(await later,18)
  }
})

test('a setter can throw after await and an absent optional method skips all arguments',async()=>{
  const src='class B{set x(v){throw Error("setter "+v)}}class C extends B{async run(){super.none?.(await missing());super.x=await 3}}return new C().run()'
  for(const minify of [false,true])await assert.rejects(run(src,minify),/setter 3/)
})
