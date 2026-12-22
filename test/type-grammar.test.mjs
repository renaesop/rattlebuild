import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform } from '../index.mjs'

const ts = {loader:'ts'}
const load = code => import('data:text/javascript,' + encodeURIComponent(code))

test('variance belongs on alias, class and interface type parameters',async()=>{
  const src = [
    'type Pipe<in A, out B> = (arg: A) => B;',
    'interface Read<out T> { get(): T }',
    'class Pair<in out const T>{value: T; constructor(v:T){this.value=v}}',
    'function make<const T>(x:T): Pair<T> {return new Pair(x)}',
    'const f: <const T>(a:T)=>T = x=>x;',
    'export const result=make(f(42)).value;'
  ].join('\n')
  for(const minify of [false,true]) assert.equal((await load((await transform(src,{...ts,minify})).code)).result,42)
  for(const [input,modifier] of [
    ['function f<out T>() {}','out'],
    ['class C { f<in T>() {} }','in'],
    ['type A<const T> = T','const'],
    ['interface A<const T> {}','const'],
    ['type A<out in T> = T','in'],
    ['type A<in out out T> = T','out'],
    ['const f=<out T>(x:T)=>x','out'],
    ['type F = new <in T>() => T','in'],
  ]) await assert.rejects(transform(input,ts),{name:'SyntaxError',message:'The modifier "' + modifier + '" is not valid here:'})
})

test('invalid modifiers are reported at their own tokens in source order',async()=>{
  const input='type F=\n  <in A, out B>(a:A) => B;'
  await assert.rejects(transform(input,{...ts,sourcefile:'grammar.ts'}),error=>{
    assert.equal(error.name,'SyntaxError')
    assert.deepEqual(error.errors.map(e=>[e.text,e.location.file,e.location.line,e.location.column,e.location.length]),[
      ['The modifier "in" is not valid here:','grammar.ts',2,3,2],
      ['The modifier "out" is not valid here:','grammar.ts',2,9,3],
    ])
    return true
  })
  await assert.rejects(transform('type F = <in out T>() => T',ts),error=>{
    assert.deepEqual(error.errors.map(e=>e.text),['The modifier "in" is not valid here:'])
    return true
  })
  assert.equal((await transform('type F<in A, out B>=(a:A)=>B;let n:F<X,Y>',ts)).code,'let n;\n')
})

test('tuple labels distinguish contextual names from reserved words',async()=>{
  assert.equal((await transform('type Tags=[keyof:string, infer?:number, readonly?:boolean, ...rest: T[]];let a:Tags',ts)).code,'let a;\n')
  assert.equal((await transform('type Tags=[new:string, typeof:number, import:unknown, function:boolean]',ts)).code,'')
  for (const key of ['class','break','in','throw','return','switch','const']) {
    await assert.rejects(transform('type Tags=['+key+': number]',ts),{message:'Unexpected "' + key + '"'})
  }
})

test('type operators consume their operands and private names require a qualifying type query',async()=>{
  const src='type K=keyof "text";type P=keyof 1;type S=keyof `key`;type T=typeof this.#token;let n: K'
  assert.equal((await transform(src,ts)).code,'let n;\n')
  for(const [input,message] of [
    ['type Q = T extends U ? keyof : X', 'Unexpected ":"'],
    ['type Q = T extends U ? readonly : X', 'Unexpected ":"'],
    ['type Q = T extends U ? infer : X', 'Expected identifier but found ":"'],
    ['type R = T extends U', 'Transform failed with 1 error:\n<stdin>:1:20: ERROR: Expected "?" but found end of file'],
    ['let x: typeof #value', 'Expected identifier but found "#value"'],
    ['let x: {[new: string]: number}', 'Expected "(" but found ":"'],
    ['let x: {[import: string]: number}', 'Expected "(" but found ":"'],
    ['let x: {[typeof: string]: number}', 'Expected identifier but found ":"'],
    ['let x: Foo<in T>', 'Unexpected "in"'],
    ['let x: Foo<out T>', 'Expected ">" but found "T"'],
    ['let x: Foo<T,>', 'Unexpected ">"'],
  ]) await assert.rejects(transform(input,ts),{name:'SyntaxError',message})
})

test('empty declaration parameters and type arguments use distinct parsing contexts',async()=>{
  assert.equal((await transform('type A<> = string;interface B<> {}',ts)).code,'')
  for (const src of ['class A<> {}','class A {method<>() {}}','type A = <>() => number','type A = {method<>(): number}','type T = new <const>()=>X']) {
    await assert.rejects(transform(src,ts), {message:'Expected identifier but found ">"'})
  }
  await assert.rejects(transform('const x=<>()=>1',ts),{message:'Unexpected ">"'})
})

test('generic probes never consume relational operators or leak diagnostics',async()=>{
  const src = [
    'const async=(x:number)=>x;',
    'const a=1,b=3,c=4;',
    'const val=<A extends B ? C : D>(42);',
    'const factory=<T,>(x:T)=>x;',
    'export const result=[async<A,B>(val), a<b+c>(1), a<b && c>(2), factory<number>(42),a<T> << 2];',
  ].join('\n')
  const {code,warnings} = await transform(src,ts)
  assert.deepEqual(warnings,[])
  assert.deepEqual((await load(code)).result,[42,false,true,42,4])
  for(const input of ['x=<T,>(y)','x=<const T>(y)','x=<T extends U>(y)','x=async<T,>(y)']) {
    await assert.rejects(transform(input,ts),{message:'Expected "=>" but found end of file'})
  }
})

test('arrow return types can be parenthesized without becoming parameter lists',async()=>{
  for(const type of ['a | b', 'a & b', 'y[]', 'a<T>', 'typeof y', 'true', '{x: A | B}']) {
    assert.equal((await transform('let f = (y: any): ('+type+') => y',ts)).code,'let f = (y) => y;\n')
  }
  const src='type F = ({a: [first, ...rest], ...other}: A, [,n]: B) => void;let f: F'
  assert.equal((await transform(src,ts)).code,'let f;\n')
  await assert.rejects(transform('type F = ({...if}) => {}',ts),{message:'Unexpected "..."'})
  assert.equal((await transform('function foo(x: boolean): asserts\nx',ts)).code,'x;\n')
})

test('TSX type argument errors point into the original source',async()=>{
  await assert.rejects(transform('const bad = <View<out T> />',{loader:'tsx'}),error=>{
    assert.equal(error.message,'Expected ">" but found "T"')
    assert.equal(error.errors[0].location.column,22)
    return true
  })
})
