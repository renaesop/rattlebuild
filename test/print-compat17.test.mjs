import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=src=>transformSync(src).code

test('block else separators and nested unmatched conditionals keep the original branch structure',()=>{
  assert.equal(print('if(flag){}else fail()'),'if (flag) {\n} else fail();\n')
  assert.equal(print('if(a){f()}else if(b){g()}else h()'),'if (a) {\n  f();\n} else if (b) {\n  g();\n} else h();\n')
  assert.equal(print('if(a)if(b)if(c)go()'),'if (a) {\n  if (b) {\n    if (c) go();\n  }\n}\n')
  assert.equal(print('if(a) if(b) throw c'),'if (a) {\n  if (b) throw c;\n}\n')
  assert.equal(print('if(a)f();else g()'),'if (a) f();\nelse g();\n')
  const source='let n=0;if(a)if(b)n=1;else n=2;else n=3;return n'
  for(const minify of [false,true]){
    const run=Function('a','b',transformSync(source,{minify}).code)
    assert.deepEqual([run(true,true),run(true,false),run(false,true)],[1,2,3])
  }
  assert.throws(()=>print('if(a){}else'),SyntaxError)
})

test('logical grouping retains the right operand and higher precedence contexts',()=>{
  for(const op of ['&&','||','??']){
    assert.equal(print('return a '+op+' ((b '+op+' c) '+op+' (d '+op+' e))'),
      'return a '+op+' (b '+op+' c '+op+' (d '+op+' e));\n')
  }
  assert.equal(Function(print('return !(0 || 1) || 42'))(),42)
  assert.equal(Function(print('return "value" + (0 || 1) || 42'))(),'value1')
  assert.equal(Function(print('return (1 && (0 ?? 2)) ?? 3'))(),0)
  assert.throws(()=>print('a && b ?? c'),SyntaxError)
})

test('unary numeric identity does not discard negative zero, BigInt errors or coercions',()=>{
  assert.equal(print('f(a ? +0 : -0)'),'f(a ? 0 : -0);\n')
  assert.equal(Function(print('return 1 / -0'))(),-Infinity)
  assert.throws(Function(print('return +0n')),TypeError)
  assert.equal(Function(print('let n=0; const o={valueOf(){return ++n}};return +o+n'))(),2)
})
