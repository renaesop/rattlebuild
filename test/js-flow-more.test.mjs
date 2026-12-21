import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform, printParsed} from '../index.mjs'

const syntax = {minifySyntax:true}
const printed = async src => (await printParsed(src,syntax)).code

test('coalescing keeps the effects of a definitely non-nullish left operand', async () => {
  for (const [input, expected] of [
    ['x((a + b) ?? 1)', 'x(a + b);\n'],
    ['x(++a ?? 1)', 'x(++a);\n'],
    ['x((side(), !b) ?? 1)', 'x((side(), !b));\n'],
    ['x(/./ ?? 1)', 'x(/./);\n'],
    ['x((a && b) ?? 1)', 'x((a && b) ?? 1);\n'],
    ['x(typeof a ?? 1)', 'x(typeof a);\n'],
  ]) for (const minifySyntax of [true,false]) assert.equal((await printParsed(input,{minifySyntax})).code,expected)
  const src = 'let n=0; const o={valueOf(){n++;return 1}}; return [(o+1)??++n,n++??++n,(n++,0)??++n,n]'
  for (const minify of [true,false]) {
    assert.deepEqual(Function((await transform(src,{minify})).code)(),[2,1,0,3])
    const code = (await transform('return (+Symbol()) ?? 1',{minify})).code
    assert.throws(Function(code),TypeError)
  }
})

test('coalescing respects nulls, grouped references, inferred function names and module markers',async()=>{
  const src = 'const f=(function(){})??3; let n=0; const o={get x(){n++;return null}}; return [f.name,(o.x??4), (n++,void n)??7, n]'
  assert.deepEqual(Function(await printed(src))(),['',4,7,2])
  assert.match(await printed('x(+y ?? import.meta)'), /import\.meta/)
  const logical='let n=1; const a=null; return [(a&&n++)??99,(n++,void n)??5,n]'
  assert.deepEqual(Function(await printed(logical))(),[99,5,2])
  const indirect='"use strict"; const o={m(){return this}};return [(null??o.m)(),(0||o.m)()]'
  assert.deepEqual(Function(await printed(indirect))(),[undefined,undefined])
})

test('unused comparisons and conditional expressions retain observable reads', async () => {
  assert.equal(await printed('a === b'), 'a, b;\n')
  assert.equal(await printed('a ? b() : b()'), 'a, b();\n')
  assert.equal(await printed('a ? 1 : b()'), 'a || b();\n')
  assert.equal(await printed('a ? b() : 0'), 'a && b();\n')
  const input='let order="";const o={get t(){order+="t";return true},get y(){order+="y";return 1}}; o.t === o.y; o.t ? o.y : o.y; return order'
  assert.equal(Function(await printed(input))(),'tyty')
  assert.throws(Function(await printed('typeof x;let x')),ReferenceError)
  assert.throws(Function(await printed('missing === 1')),ReferenceError)
  assert.throws(Function(await printed('const a={valueOf(){throw 42}};a==2')),e=>e===42)
})

test('boolean conditionals use the result only where it is coerced to Boolean',async()=>{
  assert.equal(await printed('a=b?true:false'),'a = !!b;\n')
  assert.equal(await printed('a=!b?true:false'),'a = !b;\n')
  assert.equal(await printed('a=b===c?true:false'),'a = b === c;\n')
  assert.equal(await printed('if (x?y:0) foo()'),'x && y && foo();\n')
  assert.equal(await printed('if (x?0:y) foo()'),'!x && y && foo();\n')
  assert.equal(await printed('if (x?y:1) foo()'),'(!x || y) && foo();\n')
  assert.equal(await printed('if (0 == (a >>> b)) throw 0'),'if (!(a >>> b)) throw 0;\n')
  assert.equal(Function(await printed('const a=0n,b=1n; if(0 === (a << b)) return 1;return 2'))(),2)
  assert.equal(Function(await printed('let n=0;const f=()=>++n; if(0==(f()>>>f()))n++;return n'))(),3)
  const src='let n=0;function f(x,y){if(x?y:1)n++;return [(x?y:1)&&4, x?true:false, x?false:true, n]}return [f(0,2),f(1,0),f(1,3)]'
  for(const minifyWhitespace of [true,false]) {
    const code=(await transform(src,{...syntax,minifyWhitespace})).code
    assert.deepEqual(Function(code)(),[[4,false,true,1],[0,true,false,1],[4,true,false,2]])
  }
})

test('ignored expressions preserve coercion order and errors', async () => {
  assert.equal(await printed('typeof (0,x)'), 'x;\n')
  assert.throws(Function(await printed('typeof (0,missing)')),ReferenceError)
  assert.equal(await printed('x((y,null)??1)'), 'x((y, null ?? 1));\n')
  assert.equal(await printed('x((y,void z)??1)'), 'x((y, void z ?? 1));\n')
  assert.equal(await printed('`foo ${a} ${1} ${b} end`'), '`${a}${b}`;\n')
  assert.equal(await printed("'a' + b + 'c' + d"), '"" + b + d;\n')
  const src='let order="";const a={[Symbol.toPrimitive](hint){order+=hint;return 1}}; `a${a}b${a}c`; "a"+a+"a"+a;return order'
  assert.equal(Function(await printed(src))(),'stringstringdefaultdefault')
  assert.throws(Function(await printed('const a=Symbol(); `abc${a}xyz`')),TypeError)
  assert.throws(Function(await printed('const a=Symbol(); "abc"+a+"xyz"')),TypeError)
  const tag='let old,n=0;function f(x){function tag(t){if(old!==t)n++;old=t} x?tag`abc`:tag`abc`}f(1);f(0);return n'
  assert.equal(Function(await printed(tag))(),2)
})
