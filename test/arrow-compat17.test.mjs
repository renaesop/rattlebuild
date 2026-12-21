import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(input,supported={},minifyWhitespace=false)=>transformSync(input,{
  supported:{arrow:false,...supported},minifyWhitespace,
}).code

test('nested arrow defaults are lowered in source order without consuming their initializers',()=>{
  const input='var calls=[];var f=(x=((a)=>a+1)(40),g=(y=x)=>{calls.push(y);return y+1})=>g();return [f(),f(9),calls]'
  for(const compact of [false,true]){
    const code=lower(input,{},compact)
    assert.doesNotMatch(code,/=>/)
    assert.deepEqual(Function(code)(),[42,10,[41,9]])
  }
})

test('feature-specific lowerings run in arrow parameters as well as bodies',()=>{
  const input='var n=42;var f=(r=/a.b/s,s=`x${n}`,o={n})=>[r.test("a\\nb"),s,o.n];return f()'
  const code=lower(input,{'regexp-dot-all-flag':false,'template-literal':false,'object-extensions':false})
  assert.doesNotMatch(code,/=>|`|\/a.b\/s/)
  assert.match(code,/n: n/)
  assert.deepEqual(Function(code)(),[true,'x42',42])
})

test('lexical this and arguments in arrow defaults belong to the enclosing ordinary function',()=>{
  const input='function outer(){return (x=this.n,g=()=>arguments[0])=>[x,g(),this.n]}return outer.call({n:40},2).call({n:99})'
  assert.deepEqual(Function(lower(input))(),[40,2,40])
  assert.equal(Function(lower('function f(){return (x=arguments[0])=>x}return f(42)()'))(),42)
  assert.equal(Function(lower('return ((arguments=40,x=arguments+2)=>x)()'))(),42)
  assert.equal(Function(lower('return ((x=function(y=this.n){return y})=>x.call({n:42}))()'))(),42)
})

test('arrows capture the original new.target, preserving ordinary function boundaries',()=>{
  const input='function F(){ "use strict";var _newTarget=1;return (x=new.target)=>()=>[x===F,new.target===F,_newTarget,(function(){return new.target})()]}return [(new F())()(),F()()()]'
  assert.deepEqual(Function(lower(input))(),[[true,true,1,undefined],[false,false,1,undefined]])
  assert.equal(Function(lower('var obj={new:{target:42}};return (()=>obj.new.target)()'))(),42)
})

test('async arrows retain async semantics when only arrows need lowering',async()=>{
  const input='function f(){return async (x=this.n)=>await (async y=>y+1)(x)}return f.call({n:41}).call({n:0})'
  const code=lower(input)
  assert.doesNotMatch(code,/=>/)
  assert.equal(await Function(code)(),42)
  assert.equal(Function(lower('return (async=>async)(3)'))(),3)
})

test('arrows reject lexical captures before the owning environment exists',()=>{
  assert.throws(()=>lower('function f(cb=()=>this){return cb}'),/parameter initializer/)
  assert.throws(()=>lower('class C extends B { constructor(){ super(); this.read=()=>this } }'),/derived constructor/)
  assert.throws(()=>lower('class C { read=()=>this }'),/class field/)
  assert.throws(()=>lower('class C extends B { read(){ return ()=>super.x } }'),/super/)
})

test('unsupported lexical shadowing fails instead of capturing the wrong arguments object',()=>{
  for(const src of [
    'function f(){return ()=>{let arguments=42;return arguments}}',
    'function f(){const a=1,arguments=42;return ()=>arguments}',
    'function f(){try{}catch({arguments}){return ()=>arguments}}',
    'function f(){var {a:arguments}=o;return ()=>arguments}',
    'function f(){return ({arguments})=>arguments}',
  ]) assert.throws(()=>lower(src),/arguments/)
  assert.equal(Function(lower('function f(){const a=arguments;return ()=>arguments[0]+a[0]}return f(21)()'))(),42)
})

test('derived constructors may return an object without calling super',()=>{
  assert.throws(()=>lower('class C extends B {constructor(){return ()=>this}}'),/derived constructor/)
  assert.equal(Function(lower('class C {m(){return ()=>this}}var o=new C;return o.m()()===o'))(),true)
})
