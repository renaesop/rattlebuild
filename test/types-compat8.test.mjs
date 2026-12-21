import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const ts=(source,options={})=>transformSync(source,{loader:'ts',...options}).code
const rejects=(source,message)=>assert.throws(()=>ts(source),{name:'SyntaxError',message})

test('as and satisfies cannot turn the next statement into a call, index or template tag',()=>{
  const source=[
    'let calls=0;',
    'const fn=()=>{calls+=100};',
    'fn as Function',
    '(calls += 1);',
    'fn satisfies Function',
    '[calls += 2];',
    'fn as Function',
    '`value ${calls += 4}`;',
    'return calls;'
  ].join('\n')
  for(const options of [{},{minify:true},{preserveFormatting:true},{loader:'tsx'}]){
    assert.equal(Function(ts(source,options))(),7)
  }
  assert.equal(Function(ts('const fn=()=>42; return (fn as Function)()'))(),42)
  assert.equal(Function(ts('let x=3; (x as number) = 7; return x as number + 1'))(),8)
  rejects('n as number = 5','Expected ";" but found "="')
  rejects('x = f as Func(5)','Expected ";" but found "("')
  rejects('(n as number = 3)','Expected ")" but found "="')
  rejects('f as Func?.()','Expected ";" but found "?."')
  rejects('f satisfies Func ++','Expected ";" but found "++"')
})

test('definite assignment on variable bindings requires a same-line assertion and an annotation',()=>{
  assert.equal(ts('let left!: number, right!: string; var item!: Box<T>'), 'let left, right;\nvar item;\n')
  assert.equal(ts('const ready!: boolean = true'), 'const ready = true;\n')
  assert.equal(ts('let value\n!check()'), 'let value;\n!check();\n')
  rejects('let name!','Expected ":" but found end of file')
  rejects('var name! = 1','Expected ":" but found "="')
  rejects('const x!, y=1','Expected ":" but found ","')
})

test('type-only default interfaces and module declarations leave no run-time exports',()=>{
  const input=[
    'export default interface\nBox<out T> { value:T }',
    'declare module "virtual";',
    'declare module "extra"\nlet visible: Box<string>;',
    'declare namespace Tools { export as namespace tools }',
    'export as namespace Library;',
    'declare function ignored(x:string) { throw x }',
    'export const ok=1;'
  ].join('\n')
  assert.equal(ts(input),'let visible;\nexport const ok = 1;\n')
  assert.equal(ts('export default interface Foo{}; let ok: Foo',{loader:'tsx'}),'let ok;\n')
  rejects('export as namespace a.b','Expected ";" but found "."')
  rejects('declare module M {export as namespace a.b}','Expected ";" but found "."')
  rejects('export default interface\nBox','Expected "{" but found end of file')
  rejects('export interface\nBox{}','Unexpected "interface"')
  rejects('declare unknownName','Unexpected "unknownName"')
})

test('declare class fields cannot suppress method definitions or private names',()=>{
  for(const prefix of ['declare ','static declare ','declare static ']){
    for(const [member,description] of [
      ['#secret','a private identifier'],['[key: string]: number','an index signature'],
      ['work()','a method'],['get name()','a getter'],['set name(v)','a setter']
    ]) rejects('class C { '+prefix+member+' }','"declare" cannot be used with '+description)
  }
  assert.equal(ts('class C { declare x: T; abstract work(): void; declare(){} }'),
    'class C {\n  declare() {\n  }\n}\n')
})

test('class field assertions stay distinct from optional and generic methods',()=>{
  assert.equal(ts('class A { run?<T>(arg:T){return arg} n!: number }'),
    'class A {\n  run(arg) {\n    return arg;\n  }\n  n;\n}\n')
  rejects('class A { run!(){} }','Expected ";" but found "("')
  rejects('class A { async run!(){} }','Expected "(" but found "!"')
  rejects('class A { get value!(){} }','Expected "(" but found "!"')
  rejects('class A { run?<T> }','Expected "(" but found "}"')
  rejects('class A { [key]!<T>(){} }','Expected ";" but found "<"')
  rejects('class A { n\n!: number }','Expected identifier but found "!"')
  rejects('class A { accessor value<T> }','Expected ";" but found "<"')
  assert.equal(ts('interface I { accessor x: number; static accessor y: string } let a: I'),'let a;\n')
})

test('runtime parameters respect TS parameter-property and rest grammar',()=>{
  for(const modifier of ['public','private','protected','readonly','override']){
    rejects('class C { constructor('+modifier+' {x}) {} }','Expected identifier but found "{"')
    rejects('class C { constructor('+modifier+' [x]) {} }','Expected identifier but found "["')
  }
  rejects('function f(...rest:number[],){}','Expected ")" but found ","')
  rejects('(n? = 0)=>n','Unexpected "="')
  assert.equal(ts('declare function f(...r:number[],); const g=(x?:number=2)=>x;'),'const g = (x = 2) => x;\n')
})

test('TSX requires a disambiguating comma or constraint in a generic arrow',()=>{
  const tsx=source=>ts(source,{loader:'tsx'})
  assert.equal(tsx('const run = async <T,>(v:T)=>v'),'const run = async (v) => v;\n')
  assert.equal(tsx('const id = async <const T extends X>(v:T)=>v'),'const id = async (v) => v;\n')
  assert.equal(tsx('async <T>()'),'async();\n')
  assert.equal(ts('const run = async <T>(v:T)=>v'),'const run = async (v) => v;\n')
  for(const [source,message] of [
    ['async <T>()=>{}','Expected ";" but found "=>"'],
    ['async <const T>()=>{}','Unexpected "const"'],
    ['(<A, B>(a))','Expected "=>" but found ")"'],
    ['(<A, B>a=>a)','Expected "(" but found "a"'],
  ]) assert.throws(()=>tsx(source),{name:'SyntaxError',message})
})

test('namespace import aliases preserve exported values and erase type-only references',()=>{
  assert.equal(ts('namespace N { import Ref = Library.Ref; type A = Ref.Key }'),'')
  const unused='namespace N { import A = Missing; import B = A; type Shape = B; export const n=42 } return N.n'
  assert.equal(Function(ts(unused))(),42)
  const source='const base={x:42};namespace N { import source=base; export import val=source.x; export function read(){return val} } return [N.val,N.read()]'
  assert.deepEqual(Function(ts(source))(),[42,42])
  rejects('namespace N { import {x} from "wrong" }','Expected identifier but found "{"')
  rejects('namespace N { export import x from "wrong" }','Expected "=" but found "from"')
  assert.equal(ts('import dep = require("dep"); with(box){}'),'const dep = require("dep");\nwith (box) {\n}\n')
})
