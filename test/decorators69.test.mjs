import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printBundle,transformSync} from '../index.mjs'

const ts=(experimentalDecorators=false,useDefineForClassFields=false)=>({
  loader:'ts',tsconfigRaw:{compilerOptions:{experimentalDecorators,useDefineForClassFields}},
})
const lower=(source,options={})=>transformSync(source,{...ts(),...options}).code
const print=(source,{legacy=false,bundle=true,keepNames=false}={})=>printBundle({
  files:{'app.ts':source},entryPoints:['app.ts'],bundle,write:false,keepNames,
  tsconfigRaw:ts(legacy).tsconfigRaw,
}).outputFiles[0].text

test('decorated fields use the TS assignment policy and run initializers on every receiver',()=>{
  const source=`
    const log=[]
    function grow(_,context){
      context.addInitializer(function(){log.push(this.result)})
      return value=>value+1
    }
    class Counter {
      set value(n){this.result=n*2}
      @grow value=20
    }
    const a=new Counter,b=new Counter
    return [log,a.result,b.result,Object.hasOwn(a,"value")]
  `
  for(const minify of [false,true]){
    assert.deepEqual(Function(lower(source,{minify}))(),[[42,42],42,42,false])
    const defined=lower(source,{...ts(false,true),supported:{decorators:false},minify})
    assert.deepEqual(Function(defined)(),[[undefined,undefined],undefined,undefined,true])
    assert.throws(()=>Function(lower('function dec(){} class C { set x(v){throw Error("setter")} @dec x=2 } new C',{minify}))(),/setter/)
  }
})

test('assignment mode leaves supported auto-accessors intact before linking',()=>{
  assert.match(print('class Item {accessor left=2;accessor right:number} new Item'),/var Item = class \{\n  accessor left = 2;\n  accessor right;\n\};/)
  const code=print('class Box { @init count=1; @init size:number; @acc accessor total=2 } new Box')
  assert.match(code,/this\.count = __runInitializers\(_init, 12, this, 1\), __runInitializers\(_init, 15, this\)/)
  assert.match(code,/this\.size = __runInitializers\(_init, 16, this\), __runInitializers\(_init, 19, this\)/)
  assert.match(code,/__privateAdd\(this, _total, __runInitializers\(_init, 8, this, 2\)/)
  assert.doesNotMatch(code,/__publicField/)
})

test('keepNames establishes the original class name before legacy decoration, never on the replacement',()=>{
  const text=print('@wrap export class Item {}',{legacy:true,keepNames:true})
  assert.match(text,/var Item = class \{\n\};\n__name\(Item, "Item"\);\nItem = __decorateClass\(\[\n  wrap\n\], Item\);/)
  const source=`
    const names=[],__name=7
    function replace(C){names.push(C.name);return class Other extends C{}}
    @replace class Item { static read(){return Item} }
    @replace class Label { static name="custom" }
    return [names,Item.name,Item.read()===Item,__name]
  `
  for(const minify of [false,true]){
    const code=lower(source,{...ts(true,true),keepNames:true,minify})
    assert.deepEqual(Function(code)(),[['Item','custom'],'Other',true,7])
    assert.doesNotMatch(lower('@wrap class Item {}',{...ts(true),minify}),/__name/)
  }
})

test('legacy parameter decorators resolve in the outer scope across nested static assignments',()=>{
  const source=`
    const calls=[]
    function capture(fn){return (_,key,i)=>{calls.push([fn(),key,i])}}
    class Factory {
      static inner=class {
        static build=value=>{
          class Item {
            read(@capture(()=>value) value=2){}
            pass(@capture(()=>value) value=3){return value}
          }
          return Item
        }
      }
    }
    const A=Factory.inner.build(5), B=Factory.inner.build(7)
    return [calls,new A().pass(),new B().pass(8)]
  `
  const text=print(source,{bundle:false,legacy:true})
  assert.match(text,/static \{\n    this\.inner = class \{\n      static \{\n        this\.build = /)
  assert.match(text,/read\(value2 = 2\)/)
  for(const minify of [false,true]){
    const code=lower(source,{...ts(true),minify})
    assert.deepEqual(Function(code)(),[[[5,'read',0],[5,'pass',0],[7,'read',0],[7,'pass',0]],3,8])
  }
})

test('bundled standard decorators distinguish the outer binding from the immutable class name',()=>{
  const emit=text=>printBundle({files:{'app.ts':text},entryPoints:['app.ts'],bundle:true,write:false}).outputFiles[0].text
  const code=emit('@prepare()\n@(select())\nexport default class Item { @mark copy(){return new Item} }')
  assert.match(code,/var Item = @prepare\(\) @\(select\(\)\) class _Item \{/)
  assert.match(code,/return new _Item\(\);/)
  assert.match(code,/Item as default/)
  assert.match(emit('@dec class Box {}'),/var Box = @dec class \{\n\};/)
  assert.match(emit('export @dec class Box { static read(){return Box} }'),/var Box = @dec class _Box \{/)
  const collision=emit('let _Box=1; @dec class Box { static read(){return Box} } send(_Box)')
  assert.match(collision,/class _Box2 \{/)
  assert.match(collision,/return _Box2;/)
  const shadow=emit('@dec class Item { read(Item){return Item} }')
  assert.match(shadow,/read\(Item\) \{\n    return Item;/)
  const short=emit('@dec class Item { read(){return {Item}} }')
  assert.doesNotMatch(short,/\{ _Item \}/)
  assert.throws(()=>emit('@first export @second class Oops {}'),/Decorators are not valid here/)
})

test('standard decorators keep the original constructor for instance and static elements',()=>{
  const emit=text=>printBundle({files:{'app.js':text},entryPoints:['app.js'],bundle:true,write:false,supported:{decorators:false}}).outputFiles[0].text
  const code=emit('class Child extends Parent { @mark read(){return Child} }')
  assert.match(code,/var _Child = class _Child extends \(_a = Parent, _read_dec = \[mark\], _a\) \{/)
  assert.match(code,/super\(\.\.\.arguments\);\n    __runInitializers\(_init, 5, this\);/)
  assert.match(code,/return _Child;/)
  assert.match(code,/__decoratorStart\(_a\);/)
  assert.match(code,/__decoratorMetadata\(_init, _Child\);\nvar Child = _Child;/)
  const source=`
    const log=[]
    function mark(value,ctx){
      ctx.addInitializer(function(){log.push(ctx.name)})
    }
    class Parent { constructor(v){this.v=v;log.push(v)} }
    function make() {
      class Child extends Parent {
        @mark static accessor owner=Child
        @mark field=Child
        @mark method(){return Child}
      }
      const Original=Child
      Child=class Other {}
      return Original
    }
    const A=make(),B=make(),a=new A(1),b=new B(2)
    return [log,A.name,A!==B,A.owner===A,B.owner===B,a.field===A,b.field===B,a.method()===A,b.method()===B]
  `
  for(const minify of [false,true]){
    const js=transformSync(source,{supported:{decorators:false},minify}).code
    assert.deepEqual(Function(js)(),[['owner','owner',1,'method','field',2,'method','field'],'Child',true,true,true,true,true,true,true])
  }
})

test('member decoration preserves local and shorthand bindings and inherited metadata',()=>{
  const source=`
    const sym=Symbol.metadata || Symbol.for("Symbol.metadata")
    class Base {}
    Base[sym]={parent:true}
    const events=[]
    function tag(_,ctx){events.push(ctx.metadata.parent)}
    class Child extends Base {
      @tag read(Child){return {Child}}
      @tag owner(){return Child}
    }
    const K=Child
    Child=null
    return [events,new K().read(42).Child,new K().owner()===K]
  `
  const code=transformSync(source,{supported:{decorators:false}}).code
  assert.deepEqual(Function(code)(),[[true,true],42,true])
})

test('invalid bases and proxy prototype reads happen before member decorator factories',()=>{
  const source=`
    const log=[]
    function factory(){log.push("factory");return ()=>{log.push("apply")}}
    function define(Parent) {
      class Child extends Parent { @factory() self(){return Child} }
      return new Child().self()===Child
    }
    const base=new Proxy(class {},{get(target,key,receiver){
      if(key==="prototype") log.push("prototype")
      return Reflect.get(target,key,receiver)
    }})
    try{define(42)}catch(e){log.push(e instanceof TypeError)}
    const valid=define(base)
    return [log,valid]
  `
  for(const minify of [false,true]){
    const js=transformSync(source,{supported:{decorators:false},minify}).code
    assert.deepEqual(Function(js)(),[[true,'prototype','factory','apply'],true])
  }
})

test('assignment-mode decorated static fields retain strict setter behavior',()=>{
  const src=`
    const log=[]
    function mark(){return value=>value}
    class Parent { static set target(v){log.push(v)} }
    class Child extends Parent { @mark static target=Child }
    return [log.length,log[0]===Child,Object.hasOwn(Child,"target")]
  `
  for(const target of ['esnext','es2015']){
    assert.deepEqual(Function(lower(src,{target}))(),[1,true,false])
    const sealed='function mark(){} class Parent { static get count(){return 1} } class Child extends Parent { @mark static count=Child }'
    assert.throws(()=>Function(lower(sealed,{target}))(),TypeError)
  }
})

test('legacy computed methods observe class replacement without exposing an early class value',()=>{
  const src=`
    const log=[]
    function replace(K){log.push("replace");return class Replaced extends K{}}
    function mark(){log.push("mark")}
    function make() {
      function key(){
        try{log.push(typeof Item)}catch(e){log.push(e instanceof ReferenceError)}
        return "read"
      }
      @replace class Item {
        @mark [key()](){return Item}
        static create(){return new Item}
        static first=new Item
        static observed=Item.first.read()
      }
      const A=Item
      const replaced=A.first.read()===A && A.create() instanceof A && A.name==="Replaced"
      Item=class Later {}
      return [A.observed===Object.getPrototypeOf(A),replaced,A.first.read()===Item,A.create() instanceof Item]
    }
    const a=make(),b=make()
    return [a,b,log]
  `
  for(const target of ['esnext','es2015']) for(const minify of [false,true]){
    const code=lower(src,{...ts(true),target,minify})
    assert.deepEqual(Function(code)(),[[true,true,true,true],[true,true,true,true],[true,'mark','replace',true,'mark','replace']])
  }
})
