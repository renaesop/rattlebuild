import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(source,minifySyntax=true,target)=>transformSync(source,{minifySyntax,target}).code
const evaluate=(source,expected)=>{
  for(const minifySyntax of [false,true])for(const minifyWhitespace of [false,true]){
    const {code}=transformSync(source,{minifySyntax,minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('ordinary output uses a value expression for the global undefined',()=>{
  assert.equal(print('return a.x === null || a.x === undefined',false),'return a.x === null || a.x === void 0;\n')
  assert.equal(print('return undefined !== a && a !== null',false),'return void 0 !== a && a !== null;\n')
  assert.equal(print('let x = undefined',false),'let x = void 0;\n')
  assert.equal(print('let x = undefined'),'let x;\n')
  assert.equal(print('return +undefined',false),'return NaN;\n')
  assert.equal(print('return a == undefined'),'return a == null;\n')
  evaluate('function f(NaN){return +undefined}return Number.isNaN(f(42))',true)
  evaluate('var x=1;var x=undefined;return x',undefined)
  evaluate('return [delete (undefined),typeof undefined,undefined===null]',[false,'undefined',false])
})

test('binding positions, dynamic scope, assignments and temporal dead zones retain references',()=>{
  evaluate('function f(undefined){return undefined===null||undefined===7}return f(7)',true)
  evaluate('function f({x:undefined=5}={}){return [undefined,undefined===null]}return f()',[5,false])
  evaluate('const fn=\\u0075ndefined=>undefined+1;return fn(41)',42)
  evaluate('let result;try{throw 42}catch(undefined){result=undefined}return result',42)
  evaluate('let result;with({undefined:42}) result=undefined;return result',42)
  for(const syntax of [false,true]){
    assert.equal(print('with(obj) log(undefined);log(undefined)',syntax),'with (obj) log(undefined);\nlog(void 0);\n')
  }
  evaluate('let read;with({undefined:42}){read=()=>undefined}return read()',42)
  evaluate('function f(){eval("var undefined = 42");return undefined}return f()',42)
  evaluate('function f(){let undefined;[undefined]=[42];return undefined}return f()',42)
  for(const syntax of [false,true])assert.throws(Function(print('return undefined;let undefined',syntax)),ReferenceError)
  assert.throws(()=>print('const undefined'),SyntaxError)
})

test('typeof comparisons preserve unresolved reads, abrupt completion and side effects',()=>{
  assert.equal(print('return typeof x === "undefined"'),'return typeof x > "u";\n')
  assert.equal(print('return "undefined" != typeof x'),'return typeof x < "u";\n')
  assert.equal(print('return typeof x !== "undefined"',false),'return typeof x !== "undefined";\n')
  evaluate('return "undefined" == typeof neverDeclared',true)
  evaluate('let n=0,x={get p(){n++;return 1}};return [typeof x.p==="undefined","undefined"!==typeof x.p,n]',[false,true,2])
  evaluate('let xs=[null,void 0,false,42,2n,"",Symbol(),()=>0,{}];return xs.map(x=>typeof x==="undefined")',[false,true,false,false,false,false,false,false,false])
  evaluate('return typeof x + "!" === "undefined"',false)
  assert.throws(Function(print('return typeof value === "undefined"; let value')),ReferenceError)
})

test('strict nullish pairs collapse only for a repeatable local read',()=>{
  assert.equal(print('let x;return x===null||x===undefined'),'let x;\nreturn x == null;\n')
  assert.equal(print('let x;return undefined!==x&&x!==null'),'let x;\nreturn x != null;\n')
  assert.equal(print('let x;return null===x||x===undefined?backup:x'),'let x;\nreturn x ?? backup;\n')
  assert.doesNotMatch(print('let x;return x!==undefined&&x!==null?x:backup',true,'es2019'),/\?\?/)
  evaluate('let n=0,obj={get x(){return ++n===1?1:void 0}};return [obj.x===null||obj.x===undefined,n]',[true,2])
  evaluate('let n=0;return [void n++ == null,void n++ === undefined,n]',[true,true,2])
  evaluate('function f(undefined){let x;return x===null||x===undefined}return f(1)',false)
  evaluate('let x=42;return x===undefined||x!==null',true)
  evaluate('let x;return x===null||x===undefined?7:x',7)
  const src='return __testChangingValue === null || __testChangingValue === undefined'
  let calls=0
  const scope={get __testChangingValue(){return ++calls===1?42:undefined}}
  assert.equal(Function('scope','with(scope){'+print(src)+'}')(scope),true)
  assert.equal(calls,2)
})
