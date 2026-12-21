import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function lower(input,options={}) {
  return transformSync(input,{target:'es2019',minifySyntax:true,...options}).code
}
function check(input,expected){
  for(const minifyWhitespace of [true,false]){
    const code=lower(input,{minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('only a discarded optional chain can become a short-circuit statement',()=>{
  assert.equal(lower('value?.field'),'value == null || value.field;\n')
  assert.equal(lower('get()?.[key()]'),'var _a;\n(_a = get()) == null || _a[key()];\n')
  assert.equal(lower('value?.field',{minifySyntax:false}),'value == null ? void 0 : value.field;\n')
  check('let calls=0;function key(){calls++;return "x"}function f(o){o?.[key()]}f(null);f({x:1});return calls',1)
  check('function f(o){return o?.field}return [f(null),f({field:false})]',[undefined,false])
  check('let obj=null;return [obj?.a?.b,delete obj?.x,obj?.f()??"missing"]',[undefined,true,'missing'])
})

test('an optional call of a selected identifier remains indirect and keeps method values detached',()=>{
  assert.equal(lower('eval?.(source)'),'eval == null || (0, eval)(source);\n')
  assert.equal(lower('(false ? fail : fn)?.(arg)',{target:'es2020'}),'fn?.(arg);\n')
  check('let __local_optional_24=1;return (1?eval:0)?.("typeof __local_optional_24")','undefined')
  check('function f(eval){return (true?eval:0)?.(2)}return f(x=>x+1)',3)
  check('"use strict";let obj={m(){return this}};return (true?obj.m:null)?.()',undefined)
  check('var i=0;function f(fn){(0,fn)?.(++i)}f(null);f(function(){});return i',1)
  check('var i=0;var o={get f(){i++;return function(){return this===o}}};return [o.f?.(),i]',[true,1])
  assert.throws(()=>lower('a?.b = c'),SyntaxError)
})

test('mutating getters and custom call properties cannot intercept a lowered method',()=>{
  check('function m(x){return this.n+x}m.call=0;m.apply=0;let o={n:40,get m(){o=null;return m}};return o?.m?.(2)',42)
  check('var n=0;try{(null?.m)(++n)}catch(e){return [e.name,n]}',['TypeError',1])
  check('function m(){return this.n}m.call=null;class B{get m(){return m}}class C extends B{f(){this.n=7;return super.m?.()}}return new C().f()',7)
  check('let o={n:4,m(){return this.n}};return (o?.m)?.()',4)
})

test('only a stable local receiver can be reused after reading a getter',()=>{
  assert.equal(lower('function f(p){let o=p;o.x??=3}',{minifySyntax:false}),'function f(p) {\n  var _a;\n  let o = p;\n  (_a = o.x) != null ? _a : o.x = 3;\n}\n')
  check('let saved;function f(a){let o=a;o.x??=4}const a={get x(){return null},set x(v){saved=v}};f(a);return saved',4)
  check('let saved;function f(){let o={get x(){o={};return null},set x(v){saved=v}};o.x??=5;return [saved,o.x]}return f()',[5,undefined])
  check('var result;var o={get x(){o={};return false},set x(n){result=n}};o.x||=6;return [result,o.x]',[6,undefined])
})

test('a discarded nullish assignment still reads and writes through the original receiver',()=>{
  assert.equal(lower('function f(p){const o=p;o.x??=3}'),'function f(p) {\n  var _a;\n  const o = p;\n  (_a = o.x) != null || (o.x = 3);\n}\n')
  check('var log="";function f(p){let o=p;o.x??=(log+="r",5)} f({get x(){log+="g";return null},set x(v){log+=v}});f({get x(){log+="g";return 0}});return log','gr5g')
  check('function f(p){let o=p;return o.x??=7}return [f({x:false}),f({x:null})]',[false,7])
  check('let o={};let n=0;const fn=()=>o.x??=++n;return [fn(),fn(),n]',[1,1,1])
})

test('plain calls retain the value barrier that optional calls do not require',()=>{
  assert.equal(lower('(true?eval:other)(s)'),'(0, eval)(s);\n')
  assert.equal(lower('(false?other:eval)?.(s)',{target:'es2020'}),'eval?.(s);\n')
  assert.equal(lower('(false?other:fn)(s)'),'fn(s);\n')
  check('const __local_ordinary_24=1;return (1?eval:0)("typeof __local_ordinary_24")','undefined')
  check('let seen;function m(){"use strict";seen=this}let o={m};(true?o.m:null)();return seen',undefined)
})

test('a selected global callee is read exactly once even when its getter replaces the function',()=>{
  for(const name of ['fn','eval'])for(const target of ['es2019','es2020']){
    const state={calls:0}
    let reads=0
    Object.defineProperty(state,name,{get(){return ++reads===1 ? n=>state.calls+=n : null}})
    runInNewContext(lower('(false?other:'+name+')?.(2)',{target}),state)
    assert.deepEqual([reads,state.calls],[1,2])
  }
})
