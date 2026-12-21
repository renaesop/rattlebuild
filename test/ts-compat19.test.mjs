import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

const compile=(source,options={})=>transformSync(source,{loader:'ts',...options}).code
const evaluate=source=>Function(compile(source))()

test('TypeScript export assignment runs at the end without forcing module strictness',()=>{
  assert.equal(compile('export = []; with ({}) ;'),'with ({}) ;\nmodule.exports = [];\n')
  const module={exports:null}
  const code=compile('export = make(value); let value=7; function make(n:number){return n+1}')
  Function('module',code)(module)
  assert.equal(module.exports,8)
  assert.throws(()=>compile('export = ;'),SyntaxError)
  assert.throws(()=>compile('namespace A { export = 1 }'),SyntaxError)
  assert.throws(()=>transformSync('export = 3'),SyntaxError)
  assert.equal(compile('export type Model = {id: number}'),'')
})

test('export assignment is linked as CommonJS in a TS project',()=>{
  const {outputFiles:[{text}]}=buildSync({files:{'app.ts':'module.exports = require("./lib")',
    'lib.ts':'export = data; const data={answer:42}'},entryPoints:['app.ts'],bundle:true,write:false,format:'cjs'})
  const module={exports:null}
  Function('module',text)(module)
  assert.deepEqual(module.exports,{answer:42})
})

test('an assertion after a unary expression makes an exponentiation base',async()=>{
  assert.equal(compile('await base as any ** 2'),'(await base) ** 2;\n')
  assert.throws(()=>compile('await base! ** 2'),SyntaxError)
  assert.throws(()=>transformSync('-base ** 2'),SyntaxError)
  for(const minify of [false,true]){
    const code=compile('async function power(n:number){return await n satisfies number ** 2 ** 2} return power(3)',{minify})
    assert.equal(await Function(code)(),81)
  }
})

test('namespace destructuring binds properties including shorthand and defaults',()=>{
  const src='namespace M {export function read(){return [a,b,c,tail,rest]} export let {a,b:a2=0,[key()]:[b,c=a,...tail],...rest}: any = source()} return [M.read(),M.a2]'
  for(const minify of [false,true]){
    const order=[]
    const value=Function('source','key',compile(src,{minify}))(
      ()=>{order.push('source');return {a:2,other:[3,undefined,4],still:6}},()=>{order.push('key');return 'other'})
    assert.deepEqual(value,[[2,3,2,[4],{still:6}],0])
    assert.deepEqual(order,['source','key'])
  }
  assert.throws(()=>compile('namespace M {export let [x]}'),SyntaxError)
  assert.throws(()=>compile('namespace M {export let [...a,b]=x}'),SyntaxError)
})

test('ambient namespace exports bind properties without evaluating defaults or keys',()=>{
  const code=compile('namespace M {export declare const p;export declare let [[q=fail(),{[fail()]:r}]]; export function read(){return [p,q,r]}} M.p=1;M.q=2;M.r=3;return M.read()')
  assert.deepEqual(Function(code)(),[1,2,3])
  assert.doesNotMatch(code,/fail/)
})

test('namespace bindings permit contextual await and avoid capturing other members',()=>{
  assert.deepEqual(evaluate('namespace V {export let await=4, amount=await+1; export function read(){return amount}}return [V.await,V.read()]'),[4,5])
})

test('enum object self-reference keeps identity and interpolation reverse mapping',()=>{
  const value=evaluate("const value=7; enum E {Self=E,Computed=\x60v\${value}\x60,Next=3}return [E.Self===E,E.Computed,E.v7,E[3]]")
  assert.deepEqual(value,[true,'v7',undefined,'Next'])
})

test('only namespaces containing values conflict with var or later functions',()=>{
  for (const src of ['var Q; namespace Q { ping() }','namespace Q {ping()} var Q','namespace Q {ping()} async function Q(){}']) {
    assert.throws(()=>compile(src),/The symbol "Q" has already been declared/)
  }
  assert.equal(evaluate('function Q(){} namespace Q {export let value=17} function Q(){} return Q.value'),17)
  assert.equal(compile('var Q; namespace Q {export interface Shape {}}'),'var Q;\n')
  assert.equal(compile('declare module "types" {const k:number; export = k}'),'')
  assert.equal(compile('const a=5; export = a'),'const a = 5;\nmodule.exports = a;\n')
})

test('strict module restrictions apply before namespace and enum erasure',()=>{
  assert.throws(()=>compile('export namespace API { export let yield=3 }'),/reserved word/)
  assert.throws(()=>compile('export enum Result {yield=1, value=yield}'),/reserved word/)
  assert.equal(evaluate('enum Result {yield=1, value=yield}return Result.value'),1)
})

test('merged enum locals persist within a namespace and ambient exports have no side effects',()=>{
  assert.equal(evaluate('namespace N {export enum N {One=1} export function read(){return N.One}} return N.read()'),1)
  assert.equal(evaluate('namespace N {export declare enum A{}} return typeof N'),'object')
})
