import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

const settings=(src,options={})=>({files:{'app.js':src},entryPoints:['app.js'],bundle:false,write:false,target:'es2020',...options})
const print=(src,options={})=>printBundle(settings(src,options)).outputFiles[0].text
const build=(src,options={})=>buildSync(settings(src,options)).outputFiles[0].text

test('pre-link printing leaves helper references while a build links their implementations',()=>{
  const src='class Box {value=42} send(new Box().value)'
  const text='class Box {\n  constructor() {\n    __publicField(this, "value", 42);\n  }\n}\nsend(new Box().value);\n'
  assert.equal(print(src),text)
  const code=build(src)
  assert.ok(code.endsWith(text))
  assert.equal(code.match(/function __publicField\(/g)?.length,1)
  const values=[]
  Function('send',code)(v=>values.push(v))
  assert.deepEqual(values,[42])
  assert.throws(()=>buildSync({...settings(src),omitRuntime:true}),/Invalid option/)
})

test('private storage is allocated before static fields and instance stores remain distinct',()=>{
  const src='class Cell{#value=5;empty;static #key;static active=true;read(){return this.#value}}'
  assert.equal(print(src),'var _value, _key;\nclass Cell {\n  constructor() {\n    __privateAdd(this, _value, 5);\n    __publicField(this, "empty");\n  }\n  read() {\n    return __privateGet(this, _value);\n  }\n}\n_value = new WeakMap();\n_key = new WeakMap();\n__privateAdd(Cell, _key);\n__publicField(Cell, "active", true);\n')
  for(const minify of [true,false]){
    const Cell=Function(build(src+';return Cell',{minify}))()
    const value=new Cell()
    assert.equal(value.read(),5)
    assert.throws(()=>value.read.call({}),TypeError)
    assert.equal(Cell.active,true)
    assert.deepEqual(Object.getOwnPropertyDescriptor(value,'empty'),
      {value:undefined,enumerable:true,configurable:true,writable:true})
  }
})

test('legacy TS assignments retain private state, setters and omitted public declarations',()=>{
  const src='class View {#n=2; value=5; missing; static id=7; read(){return this.#n}}'
  const opts={files:{'app.ts':src},entryPoints:['app.ts'],tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}
  assert.equal(print(src,opts),'var _n;\nclass View {\n  constructor() {\n    __privateAdd(this, _n, 2);\n    this.value = 5;\n  }\n  read() {\n    return __privateGet(this, _n);\n  }\n}\n_n = new WeakMap();\nView.id = 7;\n')
  for(const define of [false,true]){
    const code=transformSync(src+';return View',{loader:'ts',target:'es2020',tsconfigRaw:{compilerOptions:{useDefineForClassFields:define}}}).code
    const View=Function(code)()
    const writes=[]
    Object.defineProperty(View.prototype,'value',{set(value){writes.push(value)}})
    const item=new View()
    assert.deepEqual(writes,define?[]:[5])
    assert.equal(Object.hasOwn(item,'missing'),define)
    assert.equal(View.id,7)
    assert.equal(item.read(),2)
  }
})

test('earlier private initializers are visible to the next field with the same receiver',()=>{
  const src='class Box{#value=8 // observed\n  answer=this.#value}'
  const opts={target:'esnext',supported:{'class-private-field':false}}
  assert.equal(print(src,opts),'var _value;\nclass Box {\n  constructor() {\n    __privateAdd(this, _value, 8);\n    // observed\n    __publicField(this, "answer", __privateGet(this, _value));\n  }\n}\n_value = new WeakMap();\n')
  for(const minify of [false,true]){
    const code=build(src+';return new Box().answer',{...opts,minify})
    assert.equal(Function(code)(),8)
    assert.throws(()=>Function(build('class Wrong{value=this.#later;#later=1} new Wrong()',{...opts,minify}))(),TypeError)
  }
})

test('private methods and accessors are branded before earlier field initializers',()=>{
  const src='class Pair{left=this.#read();right=this.#other;#read(){return 7}get #other(){return 8}}'
  const opts={target:'esnext',supported:{'class-private-method':false,'class-private-accessor':false}}
  const code=print(src,opts)
  assert.match(code,/__privateAdd\(this, _Pair_instances\);\n    __publicField\(this, "left", __privateMethod\(this, _Pair_instances, read_fn\)\.call\(this\)\);/)
  assert.match(code,/__privateGet\(this, _Pair_instances, other_get\)/)
  for(const minify of [true,false]){
    const result=Function(build(src+';const p=new Pair(); return [p.left,p.right]',{...opts,minify}))()
    assert.deepEqual(result,[7,8])
  }
})

test('static private reads use the class being defined and reserve distinct slots across declarations',()=>{
  const src='class Red{static #value=2;static result=this.#value}class Green{static #value=9;static result=Green.#value}'
  const code=print(src)
  assert.match(code,/^var _value, _value2;\nconst _Red = class _Red/)
  assert.match(code,/__privateGet\(_Green, _value2\)/)
  const more='class Blue{static a=this.#b();static #b(){return 42}} class Cyan{ static a=Cyan.#b;static get #b(){return 43} }'
  for(const minify of [true,false]){
    const program=build(src+more+'return [Red.name,Red.result,Green.result,Blue.a,Cyan.a]',{minify})
    assert.deepEqual(Function(program)(),['Red',2,9,42,43])
  }
})

test('mixed fields preserve aliases, field order and lexical names in constructors',()=>{
  const src='let _x=10,read_fn=11;class A{#x=1;y=this.#x;z=this.#read();#read(){return 4}}return [new A().y,new A().z,_x,read_fn]'
  for(const minify of [false,true]){
    assert.deepEqual(Function(build(src,{minify}))(),[1,4,10,11])
    assert.throws(()=>Function(build('class A{static x=this.#y;static #y=2}',{minify}))(),TypeError)
    const dynamic='class A{n=this.#read();#read(){return this}#x=5; read(){return this.#x}}const a=new A();return [a.n===a,a.read()]'
    assert.deepEqual(Function(build(dynamic,{minify}))(),[true,5])
  }
})

test('TypeScript assignment mode retains native private slots when supported',()=>{
  const src='class View{#value=7;label=3;static #s=1;static count=5}'
  const opts={target:'esnext',files:{'app.ts':src},entryPoints:['app.ts'],tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}
  assert.equal(print(src,opts),'class View {\n  constructor() {\n    this.#value = 7;\n    this.label = 3;\n  }\n  #value;\n  static #s = 1;\n  static {\n    this.count = 5;\n  }\n}\n')
})

test('public calls check the private method brand and non-call references keep method semantics',()=>{
  const src='class Point { #a(){return 2} #b(){return 4} static empty; read(){return this.#a()} send(f){f(this.#b())}}'
  const output=print(src+'send(Point)',{bundle:true,format:'esm'})
  assert.match(output,/return __privateMethod\(this, _Point_instances, a_fn\)\.call\(this\);/)
  assert.match(output,/f\(__privateMethod\(this, _Point_instances, b_fn\)\.call\(this\)\);/)
  for(const minify of [false,true]){
    const Point=Function(build(src+'return Point',{minify}))()
    const value=new Point()
    assert.equal(value.read(),2)
    assert.throws(()=>value.read.call({}),TypeError)
    const log=[]
    value.send(v=>log.push(v))
    assert.deepEqual(log,[4])
    const method=Function(build('class C{#run(){return 8}read(){return this.#run}}return new C().read()',{minify}))()
    assert.equal(method(),8)
    assert.throws(()=>new method(),TypeError)
  }
})

test('static assignments retain strict writes and an instance setter cannot see a later private brand',()=>{
  const options={loader:'ts',tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}
  for(const target of ['esnext','es2020']){
    const strict=transformSync('class View{#key=3;static get blocked(){return 1} static blocked=7}',{...options,target})
    assert.throws(()=>Function(strict.code)(),TypeError)
    const src='class Row{first=1;#next=3;check(){return #next in this}}return Row'
    const Row=Function(transformSync(src,{...options,target}).code)()
    const seen=[]
    Object.defineProperty(Row.prototype,'first',{set(){seen.push(this.check())}})
    const row=new Row()
    assert.deepEqual(seen,[false])
    assert.equal(row.check(),true)
  }
})

test('class aliases remain distinct from private methods, receiver names and constructor-local variables',()=>{
  const src='class A{static #x=2;static result=this.#x}class B{#A=4;constructor(){var _A2=0}read(){return this.#A}}return [A.result,new B().read()]'
  for(const minify of [false,true]){
    assert.deepEqual(Function(build(src,{minify}))(),[2,4])
    const bad='class C{#a(){return 1} run(){return new this.#a()}}new C().run()'
    assert.throws(()=>Function(build(bad,{minify}))(),TypeError)
    assert.throws(()=>build('class D{#id=1;static #id=2}',{minify}),/already been declared/)
  }
})

test('new constructs the value of a private reference and reads the receiver once',()=>{
  const source='let calls=0;class Holder{#ctor=class{constructor(x){this.x=x}};get owner(){calls++;return this} run(){return new this.owner.#ctor(7)}}return [new Holder().run().x,calls]'
  for(const minify of [false,true]){
    assert.deepEqual(Function(build(source,{minify}))(),[7,1])
  }
})
