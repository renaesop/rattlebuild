import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printParsed,transformSync} from '../index.mjs'

const target='es2015'
test('parser output references the shared field helper while executable output links it once',async()=>{
  const src='class Foo {static x; static 123=null; y=this; empty;}'
  const {code}=await printParsed(src,{target})
  assert.equal(code,'class Foo {\n  constructor() {\n    __publicField(this, "y", this);\n    __publicField(this, "empty");\n  }\n}\n__publicField(Foo, "x");\n__publicField(Foo, 123, null);\n')
  for(const minify of [false,true]){
    const text=transformSync(src+' class Bar {x=1} return [Foo[123],new Bar().x]',{target,minify}).code
    assert.equal(text.match(/function __publicField\(/g)?.length,1)
    assert.doesNotMatch(text,/Symbol\(/)
    assert.deepEqual(Function(text)(),[null,1])
  }
})

test('own data properties bypass inherited writes, including __proto__, and bind the real this',()=>{
  const src=`
    let calls=0;
    class Base {
      static set x(v){calls++}
      set y(v){calls++}
      constructor(){this.seen=this.y}
    }
    class Derived extends Base {
      static x=7;static owner=this; "y"=this; __proto__=8; [9]=11; unset;
      constructor(s){super();this.after=this.y===this}
    }
    const c=new Derived("unused");
    const desc=Object.getOwnPropertyDescriptor(c,"unset")
    return [calls,Derived.x,Derived.owner===Derived,c.seen,c.after,c.y===c,c.__proto__,c[9],
      Object.getPrototypeOf(c)===Derived.prototype,desc.value,desc.configurable,desc.enumerable,desc.writable]`
  for(const minify of [false,true]){
    const out=transformSync(src,{target,minify}).code
    assert.deepEqual(Function(out)(),[0,7,true,undefined,true,true,8,11,true,undefined,true,true,true])
  }
})

test('lowering keeps directives and hygienic helper names across local shadows',()=>{
  const src=`"use strict";const Object=3, __publicField=4;
    class A {static a=this; b=5; constructor(__publicField2){this.value=__publicField2}}
    return [this, Object, __publicField, new A(6).value, new A().b, A.a===A]`
  for(const minify of [false,true]){
    const out=transformSync(src,{target,minify}).code
    assert.deepEqual(Function(out)(),[undefined,3,4,6,5,true])
  }
})

test('bundles retain a working class helper across imports, exports and fallback paths',async()=>{
  const files={'a.js':'import {A} from "./b";export const result=[A.x,new A().y]', 'b.js':'export class A {static x=41;y=1}'}
  const r=buildSync({files,entryPoints:['a.js'],format:'esm',bundle:true,write:false,target})
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(r.outputFiles[0].text))).result,[41,1])
  assert.throws(()=>transformSync('class Bad {static prototype=1}',{target}),/prototype/)
  const bad='class Example {x=1; constructor(){this.value=1} constructor(){}}'
  assert.throws(()=>transformSync(bad,{target}),/constructor/)
})

test('shortening keeps initialization between a direct super call and the next effect',async()=>{
  const {code}=await printParsed('class A extends B{x=1;constructor(){before();super();after(this.x)}}',{target,minifySyntax:true})
  assert.equal(code,'class A extends B {\n  constructor() {\n    before();\n    super();\n    __publicField(this, "x", 1);\n    after(this.x);\n  }\n}\n')
  const source='let log=[];class B{constructor(){log.push("base")}}class A extends B{x=1;constructor(){log.push("before");super();log.push(this.x)}}new A;return log'
  assert.deepEqual(Function(transformSync(source,{target,minify:true}).code)(),['before','base',1])
})
