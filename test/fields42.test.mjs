import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printParsed} from '../index.mjs'

test('instance and static auto-accessors use distinct brands and preserve descriptors',async()=>{
  const source='class Store{accessor count=1;static accessor last=2}'
  const supported={decorators:false,'class-private-field':false,'class-field':false}
  assert.equal((await printParsed(source,{supported})).code,
    'var _count, _last;\nclass Store {\n  constructor() {\n    __privateAdd(this, _count, 1);\n  }\n  get count() {\n    return __privateGet(this, _count);\n  }\n  set count(_) {\n    __privateSet(this, _count, _);\n  }\n  static get last() {\n    return __privateGet(this, _last);\n  }\n  static set last(_) {\n    __privateSet(this, _last, _);\n  }\n}\n_count = new WeakMap();\n_last = new WeakMap();\n__privateAdd(Store, _last, 2);\n')
  for(const minify of [false,true]){
    const {code}=transformSync(source+';return Store',{supported,minify})
    const Store=Function(code)()
    class Child extends Store {}
    const first=new Child(),second=new Store()
    assert.deepEqual([++first.count,second.count,Store.last++],[2,1,2])
    assert.equal(Store.last,3)
    const d=Object.getOwnPropertyDescriptor(Store.prototype,'count')
    assert.deepEqual([d.enumerable,d.configurable,Object.hasOwn(first,'count')],[false,true,false])
    assert.throws(()=>d.get.call({}),TypeError)
    assert.throws(()=>d.set.call({},12),TypeError)
    assert.throws(()=>Child.last,TypeError)
    assert.throws(()=>{Child.last=7},TypeError)
    assert.equal(Store.last,3)
  }
})

test('static-only private lowering retains the instance slot and evaluates computed names once',async()=>{
  const supported={decorators:false,'class-private-static-field':false,'class-static-field':false}
  const code=transformSync('class C{accessor x=1;static accessor y=2}',{supported}).code
  assert.match(code,/#x = 1;\n  get x\(\)/)
  assert.doesNotMatch(code,/#y/)
  assert.equal((await printParsed('class C{accessor [key]=null}',{supported:{decorators:false}})).code,
    'var _a;\nclass C {\n  #a = null;\n  get [_a = key]() {\n    return this.#a;\n  }\n  set [_a](_) {\n    this.#a = _;\n  }\n}\n')
  const source='let n=0;const s=Symbol();const key={[Symbol.toPrimitive](){n++;return s}};class C{accessor [key]=1}const a=new C;return [n,++a[s],(new C)[s]]'
  assert.deepEqual(Function(transformSync(source,{supported:{decorators:false}}).code)(),[1,2,1])
})

test('private logical assignments preserve short-circuiting and separate instance state',async()=>{
  const printed=await printParsed('class C{#count;constructor(){this.#count ??= 5}}',{target:'es2019'})
  assert.equal(printed.code,'var _count;\nclass C {\n  constructor() {\n    __privateAdd(this, _count);\n    var _a;\n    (_a = __privateGet(this, _count)) != null ? _a : __privateSet(this, _count, 5);\n  }\n}\n_count = new WeakMap();\n')
  const source='var n=0;class C{#x;constructor(){this.#x ??= ++n;this.#x ||= ++n;this.#x &&= ++n}read(){return this.#x}};return [new C().read(),new C().read(),n]'
  for(const target of ['es2015','es2019','es2020','es2021'])for(const minify of [false,true]){
    assert.deepEqual(Function(transformSync(source,{target,minify}).code)(),[2,4,4])
  }
  assert.throws(()=>transformSync('class C{#x;constructor(){this.#absent ??= 1}}',{target:'es2019'}),SyntaxError)
})

test('parameter initializers allocate a fresh class per call and retain inferred names',async()=>{
  assert.equal((await printParsed('function read(x=class {static a}){}',{target:'es2015'})).code,
    'function read(x = ((_a) => (_a = class {\n}, __publicField(_a, "a"), _a))()) {\n}\n')
  for(const target of ['es2015','es2019']){
    const code=transformSync('function f({value=class {static a}}={}){return value}const A=f(),B=f();return [A.name,A!==B,Object.hasOwn(A,"a"),A.a]',{target}).code
    assert.deepEqual(Function(code)(),['value',true,true,undefined])
  }
})

test('private slot names avoid temporaries and method-local shadows',()=>{
  const source='class A{#a;constructor(){this.#a ??= 7}read(){return this.#a}}'+
    'class B{#a=19;read(){return this.#a}}const a=new A(),b=new B();return [a.read(),b.read(),a,b]'
  const collision='const _x=5,__privateAdd=8;class C{#x=2;read(){return this.#x}}return [new C().read(),_x,__privateAdd]'
  for(const minify of [false,true]){
    const run=s=>Function(transformSync(s,{target:"es2019",minify}).code)()
    const [first,second,a,b]=run(source)
    assert.deepEqual([first,second],[7,19])
    assert.throws(()=>a.read.call(b),TypeError)
    assert.throws(()=>b.read.call(a),TypeError)
    assert.deepEqual(run(collision),[2,5,8])
  }
})

test('coercion of a static accessor key may throw before later keys run',()=>{
  const source='const trace=[];const key={[Symbol.toPrimitive](hint){trace.push(hint);throw 4}};'+
    'try{class C{static accessor [key]=1;accessor [trace.push(2)]=3}}catch(e){trace.push(e)}return trace'
  for(const minify of [false,true]){
    const {code}=transformSync(source,{supported:{decorators:false},minify})
    assert.deepEqual(Function(code)(),['string',4])
  }
})

test('joining statements preserves strict nullish checks for private logical assignments',()=>{
  const src='class Cell{#v;constructor(){this.#v ??= read();this.#v ??= 9}get(){return this.#v}}return new Cell().get()'
  for(const minifySyntax of [false,true]){
    const {code}=transformSync(src,{target:'es2019',minifySyntax})
    assert.match(code,/!== null && _a !== void 0/)
    const read=Function('read',code)
    assert.equal(read(()=>null),9)
    assert.equal(read(()=>undefined),9)
    assert.equal(read(()=>false),false)
    assert.throws(()=>read(()=>{throw Error("stop")}),/stop/)
  }
})
