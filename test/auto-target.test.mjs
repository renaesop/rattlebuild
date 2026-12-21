import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'
const lower=(src,options={})=>transformSync(src,{supported:{decorators:false},...options}).code

test('disabling decorators also lowers auto-accessors with native private slots',()=>{
  assert.equal(lower('class Foo { accessor x }'),
    'class Foo {\n  #x;\n  get x() {\n    return this.#x;\n  }\n  set x(_) {\n    this.#x = _;\n  }\n}\n')
  const src='class Foo {static accessor x=null}'
  assert.equal(lower(src),'class Foo {\n  static #x = null;\n  static get x() {\n    return this.#x;\n  }\n  static set x(_) {\n    this.#x = _;\n  }\n}\n')
  assert.equal(transformSync(src,{supported:{decorators:true}}).code,'class Foo {\n  static accessor x = null;\n}\n')
})

test('private slots are fresh and initialized at the original position',()=>{
  const src='let i=0;class C {#x=++i;accessor x=++i;after=++i;static accessor x=42;read(){return this.#x}}'+
    'const a=new C,b=new C;let bad=false;try{Object.getOwnPropertyDescriptor(C.prototype,"x").get.call({})}catch(e){bad=e instanceof TypeError}'+
    'return [a.read(),a.x++,a.x,a.after,b.x,C.x,bad,Object.keys(a)]'
  for (const minify of [false,true]){
    const code=lower(src,{minify})
    assert.doesNotMatch(code,/\baccessor\b/)
    assert.deepEqual(Function(code)(),[1,2,3,3,5,42,true,['after']])
  }
})

test('a computed name coerces the key once even with both a getter and a setter',()=>{
  const code=lower('let n=0;const key={toString(){n++;return "ok"}};class A{accessor [key]=1}const a=new A;return [n,++a.ok]')
  assert.deepEqual(Function(code)(),[1,2])
})
