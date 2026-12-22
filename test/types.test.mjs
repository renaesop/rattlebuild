import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform, build } from '../index.mjs'

const ts = {loader:'ts'}
const load = code => import('data:text/javascript,' + encodeURIComponent(code))

test('does not erase comparisons or assignments on a new line after contextual names', async()=>{
  const src = 'let type=1, Foo=0; type\nFoo=42; const a=2,b=3,c=4,d=0; export const result=[Foo,a < b+c > (d),a<b && c>(d),a < b >> 1, (a as number < b)];'
  for(const minify of [true,false]) {
    const {code}=await transform(src,{...ts,minify})
    assert.deepEqual((await load(code)).result,[42,true,true,false,true])
  }
  assert.equal((await transform('type\nFoo = {}',ts)).code,'type;\nFoo = {};\n')
  assert.equal((await transform('a < b + c > (d)',ts)).code,'a < b + c > (d);\n')
  assert.equal((await transform('a<b>=c',ts)).code,'a < b >= c;\n')
})

test('allows adjacent type closers before assignment and arrow tokens', async()=>{
  const src='const a: Box<A>=1;let b: Box<B<C>>=2;const sum = (): Box<D<E<F>>>=> a+b;export const value=sum();'
  const {code}=await transform(src,{...ts,minify:true})
  assert.equal(code,'const a=1;let b=2;const sum=()=>a+b;export const value=sum();\n')
  assert.equal((await load(code)).value,3)
  const kept=await transform('let a: Box<B<C>>= 1;',{...ts,preserveFormatting:true})
  assert.equal(kept.code,'let a= 1;')
  assert.equal((await transform('let a: Box<T> = x >> 2;',ts)).code,'let a = x >> 2;\n')
})

test('template, mapped, constrained infer and import types leave no runtime load',async()=>{
  const src = [
    'type Get<T> = T extends {x: infer R extends number} ? R : never;',
    'type F<T> = {-readonly [K in keyof T as `get${K}`]-?: T[K]};',
    'interface Dict { ["x"]: number; [Symbol.iterator](): Iterator<number> }',
    'let x: typeof import("./types", {with:{type:"json"}}).default = 40;',
    'const s: `${"x" | "y"}-${number}` = "x-2";',
    'export const value: Get<Dict> = x + Number(s[2]);'
  ].join('\n')
  const {code}=await transform(src,{...ts,minify:true})
  assert.equal(code,'let x=40;const s="x-2";export const value=x+Number(s[2]);\n')
  const result=await build({files:{'main.ts':src},entryPoints:['main.ts']})
  assert.equal((await load(result.outputFiles[0].text)).value,42)
})

test('instantiation expressions preserve adjacent operators and optional invocation',async()=>{
  const src='const id=<T>(x:T)=>x; const n=id?.<number>(7); const a=id<<T>(x:T)=>T>; const b=id<number>\nconst c=b(n);export const value=[a(c),b<number> === id,undefined?.<number>()];'
  assert.deepEqual((await load((await transform(src,ts)).code)).value,[7,true,undefined])
  assert.equal((await transform('f<x> ? g<y> : h<z>;',ts)).code,'f ? g : h;\n')
  assert.equal((await transform('f<x> + g<y>;',ts)).code,'f < x > +g;\n')
  assert.equal((await transform('f<x>\n(1)',ts)).code,'f(1);\n')
})

test('rejects incomplete types instead of swallowing surrounding JavaScript', async()=>{
  for(const s of ['let x: T<U;', 'const y: T<U>>=3;', 'type Bad = { x: };', 'let x: typeof import();', 'f?.<T>;', 'f<T,>();','let x: '+'A<'.repeat(120)+'T'+'>'.repeat(120)]) {
    await assert.rejects(transform(s,ts),SyntaxError,s)
  }
  assert.equal((await transform('const ok:Box<number>=42;',ts)).code,'const ok = 42;\n')
})

test('generic async arrows, abstract members, method overloads and default classes',async()=>{
  const src='abstract class B<T>{abstract run(x:T):T; declare field: T;} class C extends B<number>{run(x:number):number;run(x:number){return x+1}} const f=async <const T extends number>(x:T)=>new C().run(x); export const value=await f(41);'
  const {code}=await transform(src,ts)
  assert.doesNotMatch(code,/abstract|declare|field|<const/)
  assert.equal((await load(code)).value,42)
  assert.equal((await transform('export default class <T> implements I<T> {}',ts)).code,'export default class {\n}\n')
  const result=await build({entryPoints:['main.ts'], files:{'main.ts':'export default abstract class Box<T> {abstract v():T;}'}})
  assert.equal(typeof (await load(result.outputFiles[0].text)).default,'function')
})

test('parameter properties are initialized after super and before the remaining body',async()=>{
  const src='const log=[];class A{constructor(n){log.push(n)}}class B extends A{constructor(public readonly n:number, private label="ok"){log.push("before");super(n)\nlog.push(this.n,this.label)}}const b=new B(42);export const result=[log,b.n,b.label];'
  for (const options of [{minify:true},{},{preserveFormatting:true}]) {
    const {code}=await transform(src,{...ts,...options})
    assert.deepEqual((await load(code)).result,[['before',42,42,'ok'],42,'ok'])
  }
  assert.equal((await transform('class Point{constructor(public x){}}',ts)).code,
    'class Point {\n  constructor(x) {\n    this.x = x;\n  }\n  x;\n}\n')
  await assert.rejects(transform('class Bad{constructor(public {x}){}}',ts), SyntaxError)
})

test('function overloads and a typed this parameter leave only the implementation',async()=>{
  const src='export function fn(x:number):number; export function fn(x:string):string; export function fn(this:void,x:number|string){return x}'
  assert.equal((await transform(src,{...ts,minify:true})).code,'export function fn(x){return x}\n')
  const r=await build({entryPoints:['a.ts'],files:{'a.ts':src}})
  assert.equal((await load(r.outputFiles[0].text)).fn('ok'),'ok')
  assert.equal((await transform('const k: unique\nsymbol = Symbol();',ts)).code,'const k = /* @__PURE__ */ Symbol();\n')
})

test('ambient signatures use type grammar while runtime functions reject a trailing rest comma',async()=>{
  assert.equal((await transform('declare function fn(x: any, ...y: any, )',ts)).code,'')
  await assert.rejects(transform('function fn(x: any, ...y: any, ){}',ts),SyntaxError)
  assert.equal((await transform('const f=<{}>(y,z)=>{}',ts)).code,'const f = (y, z) => {\n};\n')
})

test('TSX distinguishes generic arrows, type arguments, attributes and intrinsic names',async()=>{
  const options={loader:'tsx'}
  const src='const React={createElement:(...args)=>args};const Box="box";const id=<const T extends number>(x:T)=>x;export const result=<Box<number> data-id={id(42)} active/>;'
  for (const minify of [true,false]) {
    const {code}=await transform(src,{...options,minify})
    assert.deepEqual((await load(code)).result,['box',{'data-id':42,active:true}])
  }
  assert.equal((await transform('<T extends/>',options)).code,'/* @__PURE__ */ React.createElement(T, { extends: true });\n')
  assert.equal((await transform('type T=Foo\n<x>y</x>',options)).code,'/* @__PURE__ */ React.createElement("x", null, "y");\n')
  assert.equal((await transform('<Foo<<T>(x:T)=>T>/>',options)).code,'/* @__PURE__ */ React.createElement(Foo, null);\n')
  await assert.rejects(transform('<Box<T>/>',{loader:'jsx'}),SyntaxError)
  await assert.rejects(transform('const bad=<T>(x:T)=>x',options),SyntaxError)
})

test('TSX leaves type signatures and relational operators on the next line in their own grammar',async()=>{
  const opts={loader:'tsx'}
  assert.equal((await transform('interface I{(x:T):T\n<U>():void}',opts)).code,'')
  assert.equal((await transform('let n:boolean=1\n < 2;',opts)).code,'let n = 1 < 2;\n')
  assert.equal((await transform('(<T,X>(y): (()=>{}) => {})',opts)).code,'((y) => {\n});\n')
})
