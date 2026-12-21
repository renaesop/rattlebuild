import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build, buildSync, transform, transformSync, stop} from '../index.mjs'

const load = text => import('data:text/javascript,'+encodeURIComponent(text))
for (const [name,source,expected] of [
  ['private fields and accessors','class A { #n = 21; get twice(){ return this.#n * 2 } } export const result = new A().twice',42],
  ['generator methods and spread','class Seq { *values(){yield 20;yield 22} } const [a,b]=[...new Seq().values()]; export const result=a+b;',42],
  ['tagged template','const tag = (a, n) => n; export const result = tag' + String.fromCharCode(96) + 'x=' + '$' + '{42}' + String.fromCharCode(96),42],
  ['conditional and indexed types','type Unbox<T> = T extends [infer U] ? U : T; type X = {readonly [P in keyof Data]?: Data[P]}; const n: Unbox<[number]> = 42; export const result = n;',42],
  ['callback, tuple labels and type assertions','type F = (n: number) => number; const args: [n:number, ok?:boolean, ...tail: number[]] = [21]; const twice:F=(x)=>x*2; export const result=<number>twice(args[0]);',42],
  ['ambient declarations','declare const remote: string; declare function f(x: string): number; declare class Env { get(): string }; export const result=42;',42],
  ['comma expressions','let x=0; export const result = (x=21,x*2)',42],
]) test(name,async () => {
  for (const minify of [false,true]) {
    const {code}=await transform(source,{loader:'ts',minify})
    assert.equal((await load(code)).result,expected)
  }
})

test('sync calls, stdin and an in-flight transform are independent across stop', async () => {
  const input=new TextEncoder().encode('1+2')
  const pending=transform(input)
  input.fill(0)
  stop()
  assert.equal(transformSync('1+2').code, '1 + 2;\n')
  assert.equal((await pending).code,'1 + 2;\n')
  assert.equal(buildSync({stdin:{contents:'let x: number = 42',loader:'ts'},write:false}).outputFiles[0].text,'let x = 42;\n')
  const request = {stdin:{contents:'const n = 42'},write:false}
  const result = build(request)
  request.stdin.contents='broken('
  assert.equal((await result).outputFiles[0].text,'const n = 42;\n')
  await assert.rejects(build({stdin:{contents:'let x='},write:false}),SyntaxError)
})

test('modern targets preserve fields, ES2015 lowers private fields', async () => {
  const src = 'class Foo { #value = 42; read() {return this.#value} } export const result=new Foo().read();'
  assert.equal((await load((await transform(src,{target:['es2022']})).code)).result,42)
  const {code} = await transform(src,{target:'es2015'})
  assert.doesNotMatch(code,/#value/)
  assert.equal((await load(code)).result,42)
  await assert.rejects(transform(src,{target:'es5'}),/Transforming class syntax to the configured target environment is not supported yet/)
})
