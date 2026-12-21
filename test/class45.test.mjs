import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printParsed} from '../index.mjs'

const output=(input,options={})=>transformSync(input,{target:'es2021',...options}).code
const run=(input,options)=>Function(output(input,options))()
const parsed=async(input,options={})=>(await printParsed(input,{target:'es2015',...options})).code

test('await in computed fields and methods suspends class evaluation in source order',async()=>{
  const src='return async function make(base,tag){const log=[];const mark=async n=>(log.push(n),n);'+
    'class Box extends (await mark(base)){[await mark(tag)]=mark("instance");[await mark("method")](){return this};'+
    'static [await mark("flag")]=mark("static");static {log.push("done")}}'+
    'const b=new Box;return [log.slice(1),await b[tag],await Box.flag,b.method()===b,b instanceof base]}'
  for(const minify of [false,true]){
    const make=run(src,{minify})
    const [a,b]=await Promise.all([make(Object,'a'),make(Object,'b')])
    assert.deepEqual(a,[['a','method','flag','static','done','instance'],'instance','static',true,true])
    assert.deepEqual(b,[['b','method','flag','static','done','instance'],'instance','static',true,true])
    assert.deepEqual((await make(Object,'different'))[0],['different','method','flag','static','done','instance'])
  }
})

test('generator resumption converts a property key once and keeps one state per evaluation',()=>{
  const input='return function* make(){class Box extends Object { [yield "first"]=1; #x=2;[yield "second"]=3;'+
    'static read(obj){return obj.#x} } return Box}'
  for(const minify of [false,true]){
    const make=run(input,{minify})
    const a=make(),b=make(),events=[],sym=Symbol('slot')
    assert.deepEqual(a.next(),{value:'first',done:false})
    assert.equal(b.next().value,'first')
    assert.equal(a.next({[Symbol.toPrimitive](hint){events.push(hint);return sym}}).value,'second')
    assert.deepEqual(events,['string'])
    assert.equal(b.next('other').value,'second')
    const B=b.next('end').value,A=a.next('last').value
    const x=new A,y=new B
    assert.deepEqual([x[sym],x.last,y.other,y.end,x.other,y[sym],A.read(x)],[1,3,1,3,undefined,undefined,2])
    assert.throws(()=>A.read(y),TypeError)
    assert.deepEqual(events,['string'])
    assert.equal(Object.getOwnPropertySymbols(A.prototype).length,0)
  }
})

test('failure during a suspended key prevents later keys and static initialization',async()=>{
  const src='return async function make(first,trace){class C{[await first]=2;[await trace("later")]=1;static {trace("init")}}return C}'
  const trace=[]
  const make=run(src)
  const bad={toString(){throw new Error('key failure')}}
  await assert.rejects(make(bad,x=>trace.push(x)),/key failure/)
  await assert.rejects(make(Promise.reject(new Error('rejected')),x=>trace.push(x)),/rejected/)
  assert.deepEqual(trace,[])
  await make('ok',x=>trace.push(x))
  assert.deepEqual(trace,['later','init'])
})

test('separate suspended classes in one block keep private names and outer class TDZ',async()=>{
  const src='return async function(){var __rbC=5;let early;const read=()=>A;'+
    'class A{#x=8;[await "a"]=3;[await "b"]=4;static {try{read()}catch(e){early=e instanceof ReferenceError}} get(){return this.#x}}'+
    'class B{#x=9;[await "c"]=5;[await "d"]=6;get(){return this.#x}}'+
    'return [__rbC,early,new A().get(),new B().get(),new A().b,new B().d]}'
  for(const minify of [false,true])assert.deepEqual(await run(src,{minify})(),[5,true,8,9,4,6])
})

test('simple static reads require no synthetic method or Symbol dependency',async()=>{
  assert.equal(output('class Shelf { static { x } }',{target:'esnext',supported:{'class-static-blocks':false}}),
    'class Shelf {\n}\nx;\n')
  const example='class Shelf { static { alpha } static {} static { omega } }'
  assert.equal(await parsed(example),'class Shelf {\n}\nalpha;\nomega;\n')
  assert.equal(await parsed(example,{minifySyntax:true}),'class Shelf {\n}\nalpha, omega;\n')
  assert.throws(()=>run('class Shelf { static { missingBinding } }'),ReferenceError)
})

test('static block calls keep class strictness, block scope, uninitialized bindings and side effects',async()=>{
  const body='class Box{static{try{}finally{record()}}}'
  assert.equal(await parsed(body),'class Box {\n}\n(() => {\n  try {\n  } finally {\n    record();\n  }\n})();\n')
  assert.equal(await parsed('(class Entry{static{try{}finally{/* @__PURE__ */ read()}}})'),
    'var _a;\n_a = class {\n}, /* @__PURE__ */ (() => {\n  try {\n  } finally {\n    /* @__PURE__ */ read();\n  }\n})(), _a;\n')
  for(const minify of [false,true]){
    const src='let trace=[];let record=()=>{try{trace.push(Box)}catch(e){trace.push(e instanceof ReferenceError)}};'+
      body+';class Second{static{var local=1;trace.push(local)}static{trace.push(typeof local)}}return trace'
    assert.deepEqual(run(src,{minify}),[true,1,'undefined'])
    assert.throws(()=>run('const frozen=Object.freeze({x:0});class Box{static{frozen.x=2}}',{minify}),TypeError)
  }
})

test('derived TS computed fields evaluate the key once, then assign to each returned receiver',async()=>{
  const options={loader:'ts',target:'esnext',tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}
  const input='class Item extends Base{[slot]=3; constructor(){ready();super(1)}}'
  assert.equal(await parsed(input,options),
    'var _a, _b;\nclass Item extends (_b = Base, _a = slot, _b) {\n  constructor() {\n    ready();\n    super(1);\n    this[_a] = 3;\n  }\n}\n')
  const src='const events=[];const slot={toString(){events.push("cast");return "x"}};'+
    'class Base{constructor(){events.push("base");return {set x(v){events.push(v)}}}}'+
    'function ready(){events.push("ready")}'+input+';new Item;new Item;return events'
  assert.deepEqual(run(src,options),['ready','base','cast',3,'ready','base','cast',3])
})

test('computed fields retain method key conversion order before static initializers',async()=>{
  const input='class Box{[first()]=4;[middle()](){} static [last()]=6}'
  assert.equal(await parsed(input),
    'var _a, _b, _c;\nclass Box {\n  constructor() {\n    __publicField(this, _c, 4);\n  }\n  [(_c = first(), _b = middle(), _a = last(), _b)]() {\n  }\n}\n__publicField(Box, _a, 6);\n')
  const src='const events=[];function key(n){events.push(n);return {toString(){events.push("key "+n);return n}}}'+
    'const first=()=>key("a"),middle=()=>key("b"),last=()=>key("c");'+input+
    'const a=new Box,b=new Box;return [events,a.a,b.a,typeof b.b,Box.c]'
  for(const minify of [false,true])assert.deepEqual(run(src,{minify}),[['a','key a','b','key b','c','key c'],4,4,'function',6])
})

test('a nested computed class uses the outer class receiver and gets its field name',async()=>{
  const src='class Outer{static Inner=class{[this.slot]}}'
  assert.equal(await parsed(src),
    'var _a;\nconst _Outer = class _Outer {\n};\n__publicField(_Outer, "Inner", (_a = _Outer.slot, class {\n  constructor() {\n    __publicField(this, _a);\n  }\n}));\nlet Outer = _Outer;\n')
  assert.deepEqual(run(src+';return [Outer.Inner.name,Object.keys(new Outer.Inner)]'),['Inner',['undefined']])
})

test('arrow expression statements that end with a block keep their terminator',()=>{
  assert.equal(output('function f(){()=>{ go() }}'),
    'function f() {\n  () => {\n    go();\n  };\n}\n')
  assert.equal(output('class X extends Base {constructor(){()=>{super()}}}'),
    'class X extends Base {\n  constructor() {\n    () => {\n      super();\n    };\n  }\n}\n')
})

test('a branch selects one super call and defines the field on its returned object',async()=>{
  const src='class Child extends Parent { n=7;constructor(pick){if (pick) super("left"); else super("right")} }'
  assert.equal(await parsed(src,{minifySyntax:true}),'class Child extends Parent {\n  constructor(pick) {\n    var __super = (...args) => (super(...args), __publicField(this, "n", 7), this);\n    pick ? __super("left") : __super("right");\n  }\n}\n')
  const base='let trace=[];class Parent { constructor(tag){trace.push(tag);return {tag,set n(v){throw v}}}}'
  for(const minify of [true,false]){
    assert.deepEqual(run(base+src+'let a=new Child(true),b=new Child(false);return [a.tag,a.n,b.tag,b.n,trace]',{minify}),['left',7,'right',7,['left','right']])
    assert.throws(()=>run('class Parent{constructor(){throw new Error("base")}}'+src+'new Child(true)',{minify}),/base/)
    assert.deepEqual(run('class Parent{constructor(n){this.v=n}}class Child extends Parent{n=7;constructor(ok){if(ok)super(1);else super(2);this.v++}}return [new Child(true).v,new Child(false).v]',{minify}),[2,3])
  }
})

test('derived class key effects follow the heritage expression, and forbidden static names leave the outer TDZ intact',()=>{
  const pre='let events=[];const key=()=>{events.push("key");return "field"};'
  for(const minify of [false,true]){
    assert.deepEqual(run(pre+'function base(){events.push("base");return class {}}class Child extends base(){[key()]=5}return [events,new Child().field,Object.getOwnPropertyNames(Child).sort()]',{minify}),
      [['base','key'],5,['length','name','prototype']])
    assert.deepEqual(run(pre+'function base(){throw new TypeError("base")}try{class Broken extends base(){[key()]=3}}catch(e){events.push(e.message)}return events',{minify}),['base'])
    // Some V8 releases read the prototype after computing keys. Preserve
    // native class behavior on the running engine, including proxy traps.
    const native=[]
    class Control extends new Proxy(class {},{get(o,k){if(k==='prototype')native.push(k);return o[k]}}){[native.push('key')]=5}
    assert.deepEqual(run(pre+'const Base=new Proxy(class {},{get(o,k){if(k==="prototype")events.push(k);return o[k]}});class Child extends Base{[key()]=5}return events',{minify}),native)
    assert.deepEqual(run('let read;try{read=()=>Bad;class Bad{ [key()](){} static [bad()]=1 }}catch{}function key(){return "k"}function bad(){return "prototype"}try{return read()}catch(e){return e instanceof ReferenceError}',{minify}),true)
  }
})
