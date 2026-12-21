import test from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const options={target:'es2015'}
const parse=async src=>(await printParsed(src,options)).code
const emit=(source,minify=false)=>transformSync(source,{...options,minify}).code

test('public static class expressions use distinct temporaries and return the constructor',async()=>{
  assert.equal(await parse('(class Named{static x=1})'),
    'var _a;\n_a = class {\n}, __publicField(_a, "x", 1), _a;\n')
  assert.equal(await parse('x=class{static value=this}'),
    'var _a;\nx = (_a = class {\n}, __publicField(_a, "value", _a), _a);\n')
  for(const minify of [false,true]){
    const src='const _a=7;let x=class Local {static x=4;static link=Local.x};let y=class{static link=this};return [_a,x.name,x.link,y.name,y.link===y]'
    assert.deepEqual(Function(emit(src,minify))(),[7,'Local',4,'y',true])
  }
})

test('lexical this uses a stable class alias while ordinary functions retain their receiver',async()=>{
  assert.equal(await parse('class Packet {static create=()=>this}'),
    'const _Packet = class _Packet {\n};\n__publicField(_Packet, "create", () => _Packet);\nlet Packet = _Packet;\n')
  assert.equal(await parse('class Packet {static read=function(){return this}}'),
    'class Packet {\n}\n__publicField(Packet, "read", function() {\n  return this;\n});\n')
  for(const minify of [false,true]){
    const src='const Symbol=0,globalThis=null;class Packet {static ctor=this;static create=()=>this;static read=function(){return this}}const first=Packet,read=Packet.read; Packet=null; return [first.name,first.ctor===first,first.create()===first,first.create.name,read.name,read(),read.call(3)]'
    assert.deepEqual(Function(emit(src,minify))(),['Packet',true,true,'create','read',undefined,3])
  }
})

test('computed field names use the outer this and convert keys once per class evaluation',async()=>{
  assert.equal(await parse('class Packet {static [this.id]}'),
    'var _a;\n_a = this.id;\nclass Packet {\n}\n__publicField(Packet, _a);\n')
  for(const minify of [false,true]){
    const events=[]
    const key={[Symbol.toPrimitive](hint){events.push(hint);return 'code'}}
    const obj={get id(){events.push('read');return key}}
    const src='const globalThis=null,Reflect=null,Symbol=null;class A{[this.id]=3}class B{static [this.id]=4}return [new A().code,new A().code,B.code]'
    assert.deepEqual(Function(emit(src,minify)).call(obj),[3,3,4])
    assert.deepEqual(events,['read','string','read','string'])
  }
})

test('nested class heritage sees its enclosing receiver, instance initializers see the instance',async()=>{
  assert.equal(await parse('class Packet { static Child=class extends this{} }'),
    'const _Packet = class _Packet {\n};\n__publicField(_Packet, "Child", class extends _Packet {\n});\nlet Packet = _Packet;\n')
  for(const minify of [false,true]){
    const src='class Base {static Child=class extends this{};static Holder=class {self=this}}const old=Base; Base=0; const h=new old.Holder;return [new old.Child instanceof old,old.Child.name,h.self===h,old.Holder.name]'
    assert.deepEqual(Function(emit(src,minify))(),[true,'Child',true,'Holder'])
  }
})

test('anonymous default exports keep the default name and never invoke a prototype setter',async()=>{
  assert.equal(await parse('export default class { static x=null }'),
    'export default class stdin_default {\n}\n__publicField(stdin_default, "x", null);\n')
  const src='export default class{static __proto__=4; static self=this}'
  for(const minify of [false,true]){
    const {default:C}=await import('data:text/javascript,'+encodeURIComponent(emit(src,minify)))
    assert.deepEqual([C.name,C.__proto__,C.self===C,Object.getPrototypeOf(C)===Function.prototype],['default',4,true,true])
  }
})

test('abrupt completion, repeated evaluations and shadowing keep distinct class environments',()=>{
  for(const minify of [false,true]){
    const src='let list=[]; for(let i=0;i<3;i++){list.push(class Item {static ref=()=>this})}return list.map(C=>C.ref()===C)'
    assert.deepEqual(Function(emit(src,minify))(),[true,true,true])
    const read='const inspect=()=>C;class C{static [inspect()]=1}'
    assert.throws(()=>Function(emit(read,minify))(),ReferenceError)
    const computed='const id={ [Symbol.toPrimitive](){return Symbol.for("key")} };class T{[id]=4}return new T()[Symbol.for("key")]'
    assert.equal(Function(emit(computed,minify))(),4)
  }
  assert.throws(()=>emit('class Bad {static prototype=1}'),/prototype/)
})

test('simple fields never call ambient Symbol or Reflect shadowed by user bindings',()=>{
  const src='const Symbol=null,Reflect=null,globalThis=0; class Box{static ref=()=>this;static [this.id]=6}return [Box.ref()===Box,Box.value]'
  for(const minify of [false,true]){
    assert.deepEqual(Function(emit(src,minify)).call({id:'value'}),[true,6])
    const hooks={}
    const error='this.observe=()=>Box;class Box{static [this.key]=1}'
    hooks.key='prototype'
    assert.throws(()=>Function(emit(error,minify)).call(hooks),TypeError)
    assert.throws(()=>hooks.observe(),ReferenceError)
  }
})
