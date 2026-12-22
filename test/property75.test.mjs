
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync,printBundle} from '../index.mjs'

const setup=(source,minifySyntax=false)=>({files:{'input.js':source},entryPoints:['input.js'],write:false,bundle:false,minifySyntax})
const render=(source,minify=false)=>printBundle(setup(source,minify)).outputFiles[0].text
const execute=(source,minify=false)=>Function(buildSync(setup(source,minify)).outputFiles[0].text+';return make')()

test('a computed regular data key can contract, and a prototype setter must keep its form',()=>{
  const src='function make(__proto__,x){return [{["__proto__"]:__proto__,["x"]:x},{__proto__:__proto__,x:x}]}'
  const parent={x:3}
  const [a,b]=execute(src,true)(parent,2)
  assert.equal(Object.getPrototypeOf(a),Object.prototype)
  assert.equal(Object.hasOwn(a,'__proto__'),true)
  assert.equal(a.__proto__,parent)
  assert.equal(Object.getPrototypeOf(b),parent)
  assert.equal(Object.hasOwn(b,'__proto__'),false)
  assert.equal(a.x,2)
  const text=transformSync(src,{minifySyntax:true}).code
  assert.ok(text.includes('{ ["__proto__"]: __proto__, x }'))
  assert.ok(text.includes('{ __proto__: __proto__, x }'))
})

test('renamed block bindings preserve property names and the outer parameter',()=>{
  for(const minify of [false,true]) {
    const entry=minify?'["__proto__"]:__proto__, ["x"]:x':'__proto__, x'
    const src='function make(__proto__,x){let first=__proto__;{let __proto__,x;return [first,{'+entry+'},()=>x]}}'
    const [first,obj,read]=execute(src,minify)(42,11)
    assert.equal(first,42)
    assert.deepEqual(Object.keys(obj),['__proto__','x'])
    assert.equal(obj.__proto__,undefined)
    assert.equal(Object.getPrototypeOf(obj),Object.prototype)
    assert.equal(read(),undefined)
    assert.ok(render(src,minify).includes('let __proto__2, x2;'))
    assert.ok(render(src,minify).includes('{ ["__proto__"]: __proto__2, x: x2 }'))
  }
})

test('a fresh name avoids surrounding bindings, nested parameters and direct eval',()=>{
  const src='function make(x){let x2=4;{let x;return [x2,{x},x=>x]}}'
  const text=render(src)
  assert.ok(text.includes('let x3;'))
  assert.ok(text.includes('{ x: x3 }'))
  assert.ok(text.includes('(x) => x') || text.includes('x => x'))
  const dynamic='function make(x){{let x;return eval("x")}}'
  assert.ok(render(dynamic).includes('let x;'))
  assert.equal(execute(dynamic)(2),undefined)
  assert.throws(()=>render('function make(x){{let x,x}}'),/declared/)
})

test('block functions have a private lexical binding and a distinct conditional copy',()=>{
  const src='if(flag){function choose(){return 7}}'
  const text=render(src)
  assert.ok(text.includes('let choose2 = function()'))
  assert.ok(text.includes('var choose = choose2;'))
  const run=Function('flag',text+'return typeof choose==="function"?choose():"missing"')
  assert.equal(run(true),7)
  assert.equal(run(false),'missing')
  const strict=render('"use strict";'+src)
  assert.doesNotMatch(strict,/var choose/)
  const evaluated=render('if(flag){eval("");function choose(){}}')
  assert.ok(evaluated.includes('function choose() {\n  }\n  eval("");'))
  const actual=transformSync('var saved; if(flag){eval("saved=choose");function choose(){return choose.name}}return [saved===choose,choose()]').code
  assert.deepEqual(Function('flag',actual)(true),[true,'choose'])
})

test('a nested block keeps the class methods and function calls on their own receivers',()=>{
  const src='if(enabled){function get(x=this){return this} class Item{static get(){return this}} send(get(),Item.get()===Item)}'
  const opts={...setup(src),bundle:true,format:'esm'}
  const text=printBundle(opts).outputFiles[0].text
  assert.ok(text.includes('let get2 = function(x = this)'))
  assert.ok(text.includes('send(get2(), Item.get() === Item);'))
  assert.ok(text.endsWith('var get;\n'))
  assert.ok(text.includes('static get()'))
})

test('assignment semantics keep this-bound instance and static initializers in the class',()=>{
  const src='class Item{x=this;static copy=this.read;static get read(){return this}method(x=this){return x}}'
  const cfg={compilerOptions:{useDefineForClassFields:false}}
  const opts={loader:'ts',tsconfigRaw:cfg}
  const text=transformSync(src,opts).code
  const Item=Function(text+'return Item')()
  const obj=new Item()
  assert.equal(obj.x,obj)
  assert.equal(obj.method(),obj)
  assert.equal(Item.copy,Item)
  assert.ok(text.includes('  static {\n    this.copy = this.read;\n  }'))
  assert.ok(text.includes('  constructor() {\n    this.x = this;\n  }'))
  const writes=[]
  const alt='class Item{x=this;set x(v){save(v)}} return new Item'
  const instance=Function('save',transformSync(alt,opts).code)(v=>writes.push(v))
  assert.deepEqual(writes,[instance])
})

test('readable binding names leave private names, assignments and eval intact',()=>{
  const src='class Box{#long=42;read(){return this.#long}}function make(arg){{let arg;arg=function(){};return [arg.name,new Box().read()]}}'
  const code=render(src)
  assert.ok(code.includes('this.#long'))
  assert.deepEqual(Function(code+'return make(9)')(),['arg',42])
  const dynamic='function make(value){{let value;return eval("value")}}'
  assert.equal(execute(dynamic)(7),undefined)
  const member='function make(x){{let x;return {x, nested:({x:1}).x}}}'
  const obj=execute(member)(3)
  assert.deepEqual(obj,{x:undefined,nested:1})
})
