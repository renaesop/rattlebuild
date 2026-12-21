import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform} from '../index.mjs'

const evaluate = async (source,minify) => {
  const {code} = await transform(source,{minify})
  return (await import('data:text/javascript,'+encodeURIComponent(code))).value
}

test('keeps sequence expressions and distinguishes in from nested relational expressions', async()=>{
  const input='let i,k,n=0; const obj={a:1,b:2}; for(k in n++,obj)n+=obj[k]; for(i=0,k=0;i<2;i++,k++)n+=k; function f(){return n++,k+n} export const value=f();'
  for (const minify of [true,false]) assert.equal(await evaluate(input,minify),8)
  assert.equal((await transform('for(var x=("y" in z);;);')).code,'for (var x = ("y" in z); ; ) ;\n')
  await assert.rejects(transform('f(,1)'), {name:'SyntaxError',message:'Unexpected ","'})
})

test('array holes, computed bindings, class heritage and accessor methods',async()=>{
  const src='const key="x";const {[key]:x}={x:3};const a=[,,x];class B extends (class {}){*if(){yield a.length}}const obj={get value(){return new B().if().next().value},set value(v){a[1]=v}};obj.value=2; export const value=[obj.value,0 in a,a[1]];'
  for (const minify of [true,false]) assert.deepEqual(await evaluate(src,minify),[3,false,2])
  await assert.rejects(transform('const {[key]} = data'), {name:'SyntaxError',message:'Expected ":" but found "}"'})
})

test('a line break after an arrow block can begin a new expression',async()=>{
  const src='let n=0; const fn=x=>{n+=x}\n(1);fn(2);export const value=n;'
  for (const minify of [true,false]) assert.equal(await evaluate(src,minify),2)
  assert.equal(await evaluate('let n=0;(x=>{n+=x})\n(3);export const value=n;',true),3)
})
