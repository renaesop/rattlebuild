import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(input,options)=>transformSync(input,options).code
const expectError=(input,message,column,options)=>{
  assert.throws(()=>print(input,options),error=>{
    assert.equal(error.errors[0].text,message,input)
    if(column!==undefined)assert.equal(error.errors[0].location.column,column,input)
    return true
  })
}

test('ordinary nested functions start fresh await and yield parameter contexts',()=>{
  const src=`
    async function* run(){
      function read(await, yield){return [await + 1,yield * 2]}
      function inner(value=await){return value}
      const awaitValue=(function(await){return inner.bind(null,await)})(3)
      yield read(awaitValue(),4)
    }
    return run()
  `
  assert.doesNotThrow(()=>Function(print(src)))
  assert.equal(print('function f(value=await){return await}'),'function f(value = await) {\n  return await;\n}\n')
  for(const input of ['async function f(){function inner(a=await x){}}','({m(a=await x){}})','class C{m(a=await x){}}']){
    expectError(input,'"await" can only be used inside an "async" function')
  }
  for(const input of ['yield 1','-yield 1','function* f(){function g(x=yield y){}}','({m(x=yield y){}})']){
    expectError(input,'Cannot use "yield" outside a generator function')
  }
})

test('formal parameter errors use the right delimiter and keep nested functions independent',()=>{
  for(const [input,keyword,close] of [
    ['async function f(a=await x){}','await',')'],
    ['async function f({[await x]:a}){}','await',']'],
    ['function* f(a=yield x){}','yield',')'],
    ['({async *f(a=yield x){}})','yield',')'],
  ]) {
    assert.throws(()=>Function(input),SyntaxError)
    assert.throws(()=>print(input),error=>{
      assert.deepEqual(error.errors.map(d=>d.text),[
        'The keyword "'+keyword+'" cannot be used here:',
        'Expected "'+close+'" but found "x"'
      ])
      assert.equal(error.errors[0].location.column,input.indexOf(keyword))
      assert.equal(error.errors[1].location.column,input.indexOf(' x')+1)
      return true
    })
  }
  for(const input of [
    'async function f(x=async()=>await 1){return x()}',
    'function* f(x=function*(){yield 1}){yield* x()}',
    'function* f({yield:x}){yield x}',
    'async function f({await:x}){return await x}',
  ]) assert.doesNotThrow(()=>Function(print(input)),input)
})

test('async arrows, async calls and arrows named async use distinct grammar',()=>{
  for(const src of ['async (x=await y)=>x','(x=await y)=>x','async function f(){(x=await y)=>x}']){
    expectError(src,'Cannot use an "await" expression here:')
  }
  expectError('function* g(){ (x=yield y)=>x }','Cannot use a "yield" expression here:')
  assert.throws(()=>print('async => await 0'),e=>{
    assert.equal(e.errors[0].notes[0].text,'Consider adding the "async" keyword here:')
    assert.equal(e.errors[0].notes[0].location.column,0)
    return true
  })
  assert.equal(print('async(x=await y)'),'async(x = await y);\n')
  assert.equal(print('async x => await ++x'),'async (x) => await ++x;\n')
  assert.throws(()=>print('async (a)\n=>a'),SyntaxError)
  assert.throws(()=>print('async x;'),/Expected "=>"/)
})

test('an async or generator method may have an ordinary property name',()=>{
  for(const name of ['await','yield']){
    for(const src of ['class C{async *'+name+'(){}}','({async *'+name+'(){}})','({'+name+':1})']){
      assert.doesNotThrow(()=>Function(print(src)))
    }
  }
  expectError('(function* yield(){})','A generator function expression cannot be named "yield"')
  expectError('async function await(){}','An async function cannot be named "await"')
  expectError('async function f(){const {await}=o}','Cannot use "await" as an identifier here:')
  expectError('function* f(){const o={yield}}','Cannot use "yield" as an identifier here:')
  expectError('class A {static {let {await}=o}}','Cannot use "await" as an identifier here:')
})

test('escaped identifiers cannot introduce an async function, await or yield expression',()=>{
  expectError('async function f(){\\u0061wait 1}','The keyword "await" cannot be escaped',19)
  expectError('function* f(){\\u0079ield 1}','The keyword "yield" cannot be escaped',14)
  assert.equal(print('function f(){ var \\u0061wait; return \\u0061wait }'),'function f() {\n  var await;\n  return await;\n}\n')
  assert.throws(()=>print('\\u0061sync x=>x'),/Expected ";"/)
  assert.throws(()=>print('({\\u0061sync m(){}})'),/Expected "}"/)
  assert.doesNotThrow(()=>Function(print('obj.\\u0061wait;obj.\\u0079ield')))
})

test('yield ends at a line terminator and delegation requires an operand',()=>{
  assert.equal(print('function *g(){yield\nvalue;yield * iterable}'),'function* g() {\n  yield;\n  value;\n  yield* iterable;\n}\n')
  assert.equal(print('function *g(){let v=[yield];return v}'),'function* g() {\n  let v = [yield];\n  return v;\n}\n')
  assert.throws(()=>print('function* g(){yield\n*iterable}'),/Unexpected "\*"/)
  assert.throws(()=>print('function* g(){yield*}'),/Unexpected "}"/)
})

test('type annotations do not change await and yield restrictions',async()=>{
  const opts={loader:'ts'}
  expectError('async value: number => value','Expected ";" but found "value"',6,opts)
  const src='const f=async <T>(x:T):Promise<T>=>await x;return f(42)'
  assert.equal(await Function(print(src,opts))(),42)
  expectError('async (x:number=await y):Promise<number>=>x','Cannot use an "await" expression here:',undefined,opts)
  assert.doesNotThrow(()=>Function(print('function foo(await:number){return await+1}',opts)))
})

test('class field initializers and static blocks reset the enclosing expression grammar',()=>{
  for(const src of [
    'async function f(){return class C { x=await 1 }}',
    'function* g(){return class C { x=yield 1 }}',
    'function* g(){return class C { static {yield 1} }}',
  ]) {
    assert.throws(()=>Function(src),SyntaxError)
    assert.throws(()=>print(src),SyntaxError,src)
  }
  for(const src of [
    'async function f(){return class C { x=await }}',
    'async function f(){return class C { [await key()](){} }}',
    'function* g(){return class C { [yield key()](){} }}',
    'class C {static {function f(await){return await}}}',
  ]) assert.doesNotThrow(()=>Function(print(src)),src)
})

test('the module grammar reserves await in nested functions even before the module marker',()=>{
  for(const src of [
    'function f(await){};export {}',
    'function f(){return await};import "lib"',
    'function f(){return \\u0061wait};await load()',
    'const f=function await(){};export {f}',
  ]) assert.throws(()=>print(src),/await/,src)
  assert.doesNotThrow(()=>Function(print('"use strict";function f(await){return await}')))
  assert.doesNotThrow(()=>print('export const value={await:1,yield:2}'))
})

test('async arrows and labelled statements respect contextual identifiers',()=>{
  for(const src of [
    'async function f(){await: while(true)break await}',
    'function* f(){yield: while(true)break yield}',
    'async true=>false','async this=>this','async enum=>enum',
  ]) {
    assert.throws(()=>Function(src),SyntaxError)
    assert.throws(()=>print(src),SyntaxError,src)
  }
  // The contextual terminal in a for-await-of head must be literal.
  expectError('async function f(){for \\u0061wait(x of y){}}','The keyword "await" cannot be escaped')
  assert.equal(print('async of => of'),'async (of) => of;\n')
  assert.doesNotThrow(()=>Function(print('function f(){await:while(true)break await}')))
})

test('legacy method parameter decorators evaluate outside the formal parameter list',()=>{
  const opts={loader:'ts',tsconfigRaw:{compilerOptions:{experimentalDecorators:true}}}
  const ordinary='function outer(){class C{f(@use(await item) x){}}}'
  assert.throws(()=>print(ordinary,opts),error=>{
    assert.equal(error.errors[0].text,'"await" can only be used inside an "async" function')
    assert.equal(error.errors[0].notes[0].text,'Consider adding the "async" keyword here:')
    assert.equal(error.errors[0].notes[0].location.column,0)
    return true
  })
  assert.doesNotThrow(()=>Function(print('async '+ordinary,opts)))
  expectError('function outer(){class C{async f(@use(await item) x){}}}',
    'The keyword "await" cannot be used here:',undefined,opts)
})

test('async declaration names follow the outer grammar but expression names use their own',async()=>{
  const fn='function outer(){async function await(){return 17}return await()} return outer()'
  const gen='function outer(){async function* await(){yield 23}return await()} return outer()'
  assert.equal(await Function(print(fn))(),17)
  assert.deepEqual(await Function(print(gen))().next(),{value:23,done:false})
  for(const star of ['', '*']){
    const decl='async function'+star+' await(){}'
    for(const src of ['async function outer(){'+decl+'}','function outer(){return ('+decl+')}']){
      assert.throws(()=>Function(src),SyntaxError)
      expectError(src,'An async function cannot be named "await"',src.indexOf('await'))
    }
    expectError('function outer(){'+decl+'} export {}',
      '"await" is a reserved word and cannot be used in an ECMAScript module')
  }
})
