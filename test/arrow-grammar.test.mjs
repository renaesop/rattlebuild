import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('arrow grammar distinguishes assignment expressions from higher-precedence operands',()=>{
  for(const [source,message] of [
    ['1 + x => 0','Expected ";" but found "=>"'],
    ['1 + () => 0','Unexpected ")"'],
    ['1 + (x) => 0','Expected ";" but found "=>"'],
    ['1 + async x => 0','Expected ";" but found "x"'],
    ['class C extends x => 0 {}','Expected "{" but found "=>"'],
    ['() => {}(1)','Expected ";" but found "("'],
    ['f(x => {}(1))','Expected ")" but found "("'],
    ['(x)/*\n*/=>x','Unexpected newline before "=>"'],
    ['async x\u2028=>x','Unexpected newline before "=>"'],
  ]) {
    assert.throws(()=>new Function(source),SyntaxError,source)
    assert.throws(()=>transformSync(source),{name:'SyntaxError',message},source)
  }
  const src='const f = (n) => n ? x=>x+1 : x=>x*2;return [f(true)(4), f(false)(4), (x => x)(9)]'
  for (const minify of [false,true]) assert.deepEqual(new Function(transformSync(src,{minify}).code)(),[5,8,9])
})

test('rest bindings must be last, without an initializer or trailing comma',()=>{
  for(const [source,message] of [
    ['(...x = y) => {}','A rest argument cannot have a default initializer'],
    ['([...x = y]) => {}','A rest argument cannot have a default initializer'],
    ['var [...x,] = []','Unexpected "," after rest pattern'],
    ['var {...x,} = {}','Unexpected "," after rest pattern'],
    ['function f({...x, y}) {}','Unexpected "," after rest pattern'],
    ['({a,b(){}})=>0','Invalid binding pattern'],
    ['([...(x)])=>0','Invalid binding pattern'],
  ]) {
    assert.throws(()=>new Function(source),SyntaxError,source)
    assert.throws(()=>transformSync(source),{name:'SyntaxError',message},source)
  }
  const valid='const f=({x,...tail},[a,...[b]],...rest)=>[x,tail.y,a,b,rest];return f({x:0,y:1},[2,3],4,5)'
  assert.deepEqual(new Function(transformSync(valid).code)(),[0,1,2,3,[4,5]])
})

test('nested parameter bindings count towards duplicate arrow parameters',()=>{
  for (const source of ['({a:x}, x)=>0', '([x],{x})=>{}', '({x}, ...x)=>0']) {
    assert.throws(()=>new Function(source),SyntaxError)
    assert.throws(()=>transformSync(source),SyntaxError,source)
  }
  const ok='const f=({x:a},{x:b=2})=>a+b;return f({x:40},{})'
  assert.equal(new Function(transformSync(ok).code)(),42)
})
