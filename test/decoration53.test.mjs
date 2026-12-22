import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function lower(src,legacy,minify=false){
 return transformSync(src,{loader:'ts',minify,tsconfigRaw:{compilerOptions:{
  useDefineForClassFields:false,experimentalDecorators:legacy
 }}}).code
}
test('removing member decorators preserves the previous field initializer boundary',()=>{
 for(const minify of [false,true]){
  const code=lower('class Foo { @dec [key("field")]=41\n @dec [key("method")](@param n:number){return this.field+n} }return new Foo().method(1)',true,minify)
  const log=[]
  const result=Function('dec','key','param',code)((_,k)=>{log.push('dec:'+k)},k=>{log.push('key:'+k);return k},(_,k,n)=>log.push(k+n))
  assert.equal(result,42)
  assert.deepEqual(log,['key:field','key:method','dec:field','method0','dec:method'])
 }
 assert.throws(()=>lower('class X { a=1 @d [n](){} }',true),SyntaxError)
})

test('assignment semantics lower standard field, method and auto-accessor decorators together',()=>{
 for(const minify of [false,true]){
  const src='class Task { @inc n=20\n @inc k\n @twice accessor count=10\n @twice accessor missing\n @wrap read(){return this.count+this.n} } return new Task()'
  const code=lower(src,false,minify)
  assert.doesNotMatch(code,/@inc|@wrap|@twice/)
  const log=[]
  const t=Function('inc','twice','wrap',code)(
    (_,ctx)=>n=>{log.push(ctx.name);return (n??0)+1},
    (_,ctx)=>({init(n){log.push(ctx.name);return (n??0)*2}}),
    fn=>function(){return fn.call(this)+1})
  assert.deepEqual(log,['n','k','count','missing'])
  assert.equal(t.read(),42)
  assert.equal(t.k,1)
  assert.equal(t.missing,0)
  assert.equal(Object.hasOwn(t,'count'),false)
 }
})
test('class decorators can replace constructors when TypeScript lowers fields to assignments',()=>{
 const code=lower('@replace class A { field=21 }return new A().value',false)
 assert.equal(Function('replace',code)(A=>class extends A {get value(){return this.field*2}}),42)
})
