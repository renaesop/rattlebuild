import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(src,minify=false)=>transformSync(src,{target:'es2015',minify}).code

// Only execute the hand-written fixtures in this file.
async function check(source,expected) {
  for(const minify of [false,true]) {
    const code=lower(source,minify)
    assert.doesNotMatch(code,/\bstatic\s*\{/)
    const mod=await import('data:text/javascript,'+encodeURIComponent(code))
    assert.deepEqual(mod.result,expected)
  }
}

test('empty static blocks do not introduce wrappers, symbols or extra class bindings',async()=>{
  assert.equal(lower('class A{static{}m(){}static{;}}'),'class A {\n  m() {\n  }\n}\n')
  assert.equal(lower('export default class {static{}}'),'export default class {\n}\n')
  assert.equal(lower('const Named=class extends Base{static {} static value(){return this}}',true),
    'const Named=class extends Base{static value(){return this}};\n')
  await check('const events=[];class A extends (events.push("base"),Object){static {}'+
    '[(events.push("key"),"x")](){return class {static{} static y=1}}static {}}'+
    'export const result=[events,A.name,new A().x().y]',[['base','key'],'A',1])
})

test('field NamedEvaluation uses converted string, number, symbol and private keys before static initialization',async()=>{
  await check('let count=0;const sym=Symbol("slot"),key={ [Symbol.toPrimitive](){count++;return sym}};'+
    'class Outer{static [key]=class{static observed=this.name};'+
    'static 7=class {static observed=this.name};static #Hidden=class{static observed=this.name};'+
    'static hidden(){return this.#Hidden} "quoted"=class{static observed=this.name}}'+
    'export const result=[count,Outer[sym].observed,Outer[7].observed,Outer.hidden().observed,new Outer().quoted.observed]',
    [1,'[slot]','7','#Hidden','quoted'])
})

test('class name inference cannot call or replace a user-defined name accessor',async()=>{
  await check('let calls=0;const C=class{static get name(){calls++;return ""}static self=this};'+
    'const before=calls;export const result=[before,C.name,calls,C.self===C]',[0,'',1,true])
  await check('const D=class {static get name(){throw 42}static {this.ok=true}};export const result=D.ok',true)
})

test('static blocks preserve the outer uninitialized declaration and class-local this',async()=>{
  await check('const observe=()=>C;let state=false;class C {static {try{observe()}catch(e){state=e instanceof ReferenceError}}'+
    'static {} static reference=()=>this;static normal=function(){return this}; static self=C}'+
    'const first=C;C=class Other{};export const result=[state,first.reference()===first,first.normal.call(7),first.self===first]',
    [true,true,7,true])
})

test('a nested class in a static field has its own receiver and evaluates keys in the enclosing class',async()=>{
  await check('class Parent{static slot="value";static Child=class extends this {'+
    '[this.slot]=this;static base=super.slot;static observed=this.name}}'+
    'const x=new Parent.Child;export const result=[x.value===x,x instanceof Parent,Parent.Child.base,Parent.Child.observed]',
    [true,true,'value','Child'])
})

test('class names are inferred for whole initializers, never for member receivers',async()=>{
  await check('const direct=class {static seen=this.name}.seen;'+
    'const grouped=(class {static seen=this.name}).seen;'+
    'const wrapped=((class {static seen=this.name}));'+
    'class Owner{static member=class {static seen=this.name}.seen;static original=class Named{static seen=this.name}}'+
    'export const result=[direct,grouped,wrapped.seen,Owner.member,Owner.original.seen]',
    ['','','wrapped','','Named'])
})

test('ordinary __proto__ bindings and prototype-setter literals have distinct naming rules',async()=>{
  await check('const __proto__=class{static seen=this.name};'+
    'const obj={__proto__:class{static seen=this.name}};'+
    'export const result=[__proto__.seen,Object.getPrototypeOf(obj).seen]',['__proto__',''])
})

test('anonymous field classes with only static accessors retain the original accessor',async()=>{
  await check('let count=0;class Outer {static inner=class{static get name(){count++;return "inner"}};'+
    'static "child"=class{static get name(){return 12}}}'+
    'export const result=[count,Outer.inner.name,count,Outer.child.name]',[0,'inner',1,12])
})

test('a parenthesized assignment target does not provide an inferred name',()=>{
  assert.equal(transformSync('(x) = y').code,'x = y;\n')
  for(const target of ['esnext','es2015'])for(const minify of [false,true]){
    for(const init of ['class {static seen=this.name}', 'function(){}', '(async ()=>0)', 'item=>item']){
      const source='let first,second;(first)='+init+';second='+init+';return [first.name,second.name]'
      const {code}=transformSync(source,{target,minify})
      assert.deepEqual(Function(code)(),['','second'],code)
    }
  }
})
