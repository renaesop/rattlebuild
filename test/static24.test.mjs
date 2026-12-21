import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

// Only execute hand-written fixtures. A target can support class fields
// without supporting the static blocks of their anonymous class values.
function check(source, expected) {
  assert.deepEqual(Function(source)(),expected)
  for (const minify of [false,true]) {
    for (const options of [
      {target:'es2022',supported:{'class-static-blocks':false}},
      {target:'es2015'}
    ]) {
      const {code}=transformSync(source,{...options,minify})
      assert.doesNotMatch(code,/\bstatic\s*\{/)
      assert.deepEqual(Function(code)(),expected,code)
    }
  }
}

test('field names are visible during nested static initialization on mixed targets',()=>{
  check('class Owner{static #Inner=class {static {this.seen=this.name}};'+
    'static read(){return this.#Inner.seen}static "foo-bar"=(class {static {this.seen=this.name}});'+
    '0x10=class {static {this.seen=this.name}};'+
    'static ["key"]=class {static {this.seen=this.name}}}'+
    'return [Owner.read(),Owner["foo-bar"].seen,new Owner()[16].seen,Owner.key.seen]',
    ['#Inner','foo-bar','16','key'])
})

test('computed field name conversion runs once before the first static block',()=>{
  check('const events=[],sym=Symbol("slot");'+
    'const key={ [Symbol.toPrimitive](hint){events.push(hint);return sym} };'+
    'class Owner{static outer=events.push("outer");[key]=class {static {events.push(this.name)}}}'+
    'const a=new Owner,b=new Owner;return [events,a[sym].name,b[sym].name,a[sym]!==b[sym]]',
    [['string','outer','[slot]','[slot]'],'[slot]','[slot]',true])
  check('let calls=0; const sym=Symbol("label");class Owner{'+
    'static [(calls++,sym)]=class{static {this.seen=this.name}}}'+
    'return [calls,Owner[sym].name,Owner[sym].seen]', [1,'[label]','[label]'])
})

test('nested initialization preserves explicit names, accessors, and member receivers',()=>{
  check('class Owner{static #inner=class Explicit {static {this.seen=this.name}};'+
    'static read(){return this.#inner.seen}static "x-y"=class {static {this.seen=this.name}}.seen;'+
    'static z=class {static get name(){return "custom"}static {this.seen=this.name}}}'+
    'return [Owner.read(),Owner["x-y"],Owner.z.seen]', ['Explicit','','custom'])
})

test('failed computed key conversion prevents later class initialization',()=>{
  check('const events=[];try{class C{static [{[Symbol.toPrimitive](){events.push("key");throw 42}}]='+
    'class {static {events.push("init")}}}}catch(e){events.push(e)}return events',
    ['key',42])
})

test('computed names remain local to each class evaluation and receiver',()=>{
  check('function make(){return class{[this.slot]=class{static {this.seen=this.name}}}}'+
    'const A=make.call({slot:"left"}),B=make.call({slot:"right"});'+
    'return [new B().right.seen,new A().left.seen,new A().left.name]',
    ['right','left','left'])
  check('let later;class C{static {}static #First=class {static {later=()=>this.name}};'+
    'static {};static ["second"]=class {static {this.f=()=>this}}}'+
    'return [later(),C.second.name,C.second.f()===C.second]', ['#First','second',true])
})
