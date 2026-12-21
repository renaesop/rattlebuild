import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

// Only execute the hand-written fixtures below. Check the emitted source
// as well, so a modern test runtime cannot mask a missed lowering step.
async function run(input, expected, options={}) {
  for (const minify of [false,true]) {
    const {code}=transformSync(input,{target:'es2015',minify,...options})
    assert.doesNotMatch(code,/\bstatic\s*\{|(?:\.|\s)#\w+/)
    const mod=await import('data:text/javascript,'+encodeURIComponent(code))
    assert.deepEqual(mod.result,expected)
  }
}

test('own fields bypass inherited setters and are outside constructor parameter scope',async () => {
  await run('let value=42, calls=0; class Base{set x(n){calls++}}'+
    'class Child extends Base { x=value; empty; constructor(value){super();this.seen=this.x} }'+
    'const c=new Child(7), d=Object.getOwnPropertyDescriptor(c,"x");'+
    'export const result=[calls,c.seen,c.hasOwnProperty("empty"),c.empty,d.enumerable,d.writable,d.configurable]',
    [0,42,true,undefined,true,true,true])
})

test('computed names convert once, in class order, before static and instance initialization',async () => {
  await run('const events=[];const log=x=>(events.push(x),x);'+
    'const key={ [Symbol.toPrimitive](){return log("key")} };'+
    'class C extends (log("base"),Object) { [log("method")](){} [key]=log("init");'+
    'static [log("static")]=log("first"); static {log("block")} [log("last")](){} }'+
    'let x=new C,y=new C;export const result=[events,x.key,y.key,Object.getOwnPropertySymbols(C.prototype).length]',
    [['base','method','key','static','last','first','block','init','init'],'init','init',0])
})

test('instance elements run immediately after the actual super call, including returns and branches',async () => {
  await run('let events=[]; class B{constructor(x){events.push(x)}}'+
    'class C extends B{ a=events.push("init"); constructor(ok){if(ok)return super("yes");else super("no"); events.push(this.a)} }'+
    'new C(true);new C(false);export const result=events',
    ['yes','init','no','init',4])
})

test('static blocks keep local bindings and static this, super and the class binding',async () => {
  await run('class Base {static n(){return 7}} class Foo extends Base {static self=this;'+
    'static {var n=super.n(); this.x=n} static {var n=2; this.x*=n} static getSelf=()=>Foo; }'+
    'const old=Foo;Foo=class Other{}; export const result=[old.x,old.self===old,old.getSelf()===old,Object.getOwnPropertySymbols(old).length]',
    [14,true,true,0])
})

test('private fields support brands, updates, destructuring, detached checks and static access',async () => {
  await run('class Box { #x=2; #y; static #count=0; constructor(){Box.#count++}'+
    'static count(){return this.#count} static read(o){return o.#x} static has(o){return #x in o}'+
    'change(){let before=this.#x++;[this.#y,this.#x]=[this.#x,9];return [before,this.#x,this.#y]}}'+
    'const b=new Box; let failures=0;for(const f of [()=>Box.read({}),()=>Box.has(1),()=>Box.count.call({})]){'+
    'try{f()}catch(e){if(e instanceof TypeError)failures++}}'+
    'export const result=[Box.has(b),Box.has({}),b.change(),Box.count(),failures,Reflect.ownKeys(b)]',
    [true,false,[2,9,3],1,3,[]])
})

test('private methods precede fields and accessor updates use a stable receiver',async () => {
  await run('let current;class Counter{ f=this.#fn; #fn(){return this.n} n=2;'+
    'get #value(){current=new Counter;return this.n} set #value(v){this.n=v}'+
    'inc(){current=this;current.#value*=3;return this.#fn()}}'+
    'const c=new Counter;export const result=[c.f(),c.inc(),current.n,c.f===current.f]', [2,6,2,true])
})

test('a private brand cannot be installed twice on the value returned by super',async () => {
  await run('class Base {constructor(o){return o}}class C extends Base {#x=42;static read(o){return o.#x}}'+
    'const obj={};new C(obj);let failed=false;try{new C(obj)}catch(e){failed=e instanceof TypeError}'+
    'export const result=[C.read(obj),failed]',[42,true])
})

test('class expressions allocate their own state and support nested computed keys',async () => {
  await run('function make(n){return class { #n=n; nested=()=>class { [this.#n]=42 }; }}'+
    'const A=make("x"),B=make("y");const X=new A().nested(),Y=new B().nested();'+
    'export const result=[new X().x,new Y().y]',[42,42])
})

test('named/default exports retain the local name and default parameters see initialized fields',async () => {
  await run('export class Base {value=7;constructor(n=this.value){this.seen=n}}'+
    'export default class Example extends Base {static cls=Example; val=this.seen+1}'+
    'export const result=[Example.cls===Example,Example.name,new Example().val]',[true,'Example',8])
  const {code}=transformSync('export default class {static value=42}',{target:'es6'})
  const {default:C}=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.deepEqual([C.name,C.value],['default',42])
})

test('targeted compilation leaves ordinary classes and unrelated property names intact',() => {
  const input='class Foo {method(){return this.class}} const obj={class: Foo}'
  assert.equal(transformSync(input,{target:'es6'}).code,'class Foo {\n  method() {\n    return this.class;\n  }\n}\nconst obj = { class: Foo };\n')
  const {code}=transformSync('class C {value: number = 42}',{loader:'ts',target:'es6'})
  assert.doesNotMatch(code,/\bvalue\s*=/)
})

test('unresolved private names are rejected instead of escaping into an ES2015 output',() => {
  assert.throws(()=>transformSync('class A { get(o){return o.#missing} }',{target:'es2015'}),SyntaxError)
})

test('auto-accessors keep their backing slots private and their accessors on the prototype',async () => {
  const input='let n=0;class A {accessor [++n]=7; static accessor name2=4;accessor #x=11;'+
    'read(){return ++this.#x}}const a=new A;const b=new A;let failed=false;'+
    'try{Object.getOwnPropertyDescriptor(A.prototype,1).get.call({})}catch(e){failed=e instanceof TypeError}'+
    'export const result=[n,++a[1],b[1],++A.name2,a.read(),a.hasOwnProperty("1"),failed]'
  for(const target of ['es6','es2022'])await run(input,[1,8,7,5,12,false,true],{target})
})

test('new receivers, nested private names and function names are preserved',async () => {
  await run('class C{#x=2;#fn(){} name=class {};constructor(a,b=this.#x){}'+
    'read(){return [new C().#x,this.#fn.name,this.name.name,C.length]}'+
    'make(){return class D{[this.#x]=42;#x}}}let failed=false;'+
    'try{new C().make()}catch(e){failed=e instanceof TypeError}'+
    'export const result=[new C().read(),failed]',[[2,'#fn','name',1],true])
})

test('computed field names can suspend in the enclosing async function',async () => {
  const {code}=transformSync('export async function make(){class C{[await Promise.resolve("x")]=42}return new C().x}',{target:'es6'})
  assert.equal(await (await import('data:text/javascript,'+encodeURIComponent(code))).make(),42)
})

test('a short-circuited receiver skips the remaining private chain and argument effects',async () => {
  await run('let n=0;class C{#m(x){return this.value+x} value=7; self=this;'+
    'static read(x){return x?.self.#m(++n)}}let failed=false;'+
    'try{C.read({})}catch(e){failed=e instanceof TypeError}'+
    'export const result=[C.read(null),C.read(new C),n,failed]',[undefined,8,1,true])
})

test('classes can shadow names used by generated field helpers',async () => {
  await run('class Object {x=1} class Symbol {x=2} class Reflect {["x"]=3}'+
    'export const result=[new Object().x,new Symbol().x,new Reflect().x]',[1,2,3])
})

test('lowering a static block leaves independent native private fields available',async () => {
  const {code}=transformSync('class A{#n=42;get(){return this.#n}}class B{static {this.n=new A().get()}}export const result=B.n',
    {target:'es2022',supported:{'class-static-blocks':false}})
  assert.match(code,/this\.#n/)
  assert.doesNotMatch(code,/\bstatic\s*\{/)
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(code))).result,42)
})
