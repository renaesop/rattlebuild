import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transform} from '../index.mjs'

const print = async (source,minifySyntax=true) => (await printParsed(source,{minifySyntax})).code
async function check(source,expected) {
  for(const minifySyntax of [true,false]) for(const minifyWhitespace of [true,false]) {
    const {code}=await transform(source,{minifySyntax,minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('literal addition uses the default primitive conversion before deciding on string concatenation',async()=>{
  for(const syntax of [false,true]) {
    assert.equal(await print('x = [] + 3',syntax),'x = "3";\n')
    assert.equal(await print('x = 1 + {}',syntax),'x = "1[object Object]";\n')
    assert.equal(await print("x = [1, null, undefined, false, 'v', 2n] + ''",syntax),'x = "1,,,false,v,2";\n')
    assert.equal(await print('return [] + typeof x',syntax),'return typeof x;\n')
    assert.equal(await print('return {} + `value ${x}`',syntax),'return `[object Object]value ${x}`;\n')
  }
  await check("return [2+3+[], 2+[]+3, [null]+5, []+true]",['5','23','5','true'])
  await check("function f(undefined){return [1,undefined,3]+''}return f('x')",'1,x,3')
  await check("return [1,,3]+''",'1,,3')
  assert.match(await print("return [1,,3]+''"),/\[1, , 3\]/)
})

test('unknown primitive conversions retain the hint, object hooks and abrupt completion',async()=>{
  await check(`let log=''
    const x={[Symbol.toPrimitive](hint){log+=hint;return 4}}
    const n=x+''+\`\${x}\`
    const m={get valueOf(){log+='g';return ()=>2}}+3
    return [n,m,log]`,['44',5,'defaultstringg'])
  await check("let x=0;return [[{toString(){x++;return 'A'}}]+'',x]",['A',1])
  await check("let x='';let a={valueOf(){x+='a';return 1}},b={valueOf(){x+='b';return 2}};(a+'')+(b+'');return x",'ba')
  await check("let s=0;try{Symbol()+''+(s=1)}catch(e){return [s,e.name]}",[0,'TypeError'])
  await check("let s=0;try{[Symbol()]+''+(s=1)}catch(e){return [s,e.name]}",[0,'TypeError'])
  await check("let s=0;try{1n+1+[]+(s=1)}catch(e){return [s,e.name]}",[0,'TypeError'])
  for(const minifySyntax of [false,true]) {
    const {code}=await transform("return [''+/ab/ig,/ab/ig.toString()]",{minifySyntax})
    assert.deepEqual(Function(code)(),['/ab/ig',minifySyntax?'/ab/ig':'/ab/gi'])
  }
  assert.match(await print("Array.prototype.join=f;return []+1"),/\[\] \+ 1/)
})

test('discarded lists drop only inert entries and preserve iterators and computed keys',async()=>{
  assert.equal(await print('[[foo,,42,,bar]]'),'foo, bar;\n')
  assert.equal(await print('var x; [1,x,...x,3]'),'var x;\n[...x];\n')
  assert.equal(await print('var x; ({a:1,x,...x,[k]:null,b:2})'),'var x;\n({ ...x, [k]: 0 });\n')
  assert.equal(await print('var a,b; a && b'),'var a, b;\n')
  assert.equal(await print('var b; a ?? b'),'var b;\na;\n')
  await check("let s='';let a={get x(){s+='x';return 0}}, k={[Symbol.toPrimitive](h){s+=h;return Symbol()}};({a:1,...a,[k]:null});return s",'xstring')
  await check('let n=0;const it={*[Symbol.iterator](){n++;yield 3}};[1,...it,0];return n',1)
  assert.throws(Function(await print('[x];let x')),ReferenceError)
  assert.throws(Function(await print('var x; [1,...x,2]')),TypeError)
  assert.throws(Function(await print('var x; missing || x')),ReferenceError)
})

test('printing known short-circuits preserves indirect calls and delete semantics',async()=>{
  for(const syntax of [false,true]) {
    assert.equal(await print('let x=(true&&a.b)()',syntax),'let x = (0, a.b)();\n')
    assert.equal(await print('delete (null??a)',syntax),'delete (0, a);\n')
    assert.equal(await print('delete (a[b])',syntax),'delete a[b];\n')
    assert.throws(Function(await print('typeof (0||missing)',syntax)),ReferenceError)
  }
  await check('"use strict";const a={m(){return this}};return [(true&&a.m)(),delete(false||a.m),typeof a.m]',[undefined,true,'function'])
  await check("void 0; 'use strict'; return this===undefined",false)
  await check("let local=1; return (true&&eval)('typeof local')",'undefined')
})

test('unused substitutions keep the string hint and sequence conditional tests',async()=>{
  assert.equal(await print('`a${x} b${y ? 1 : 2}${z}`'),'`${x}`, y, `${z}`;\n')
  assert.equal(await print("x + y + 'a' + 'b'"),'x + y + "";\n')
  await check("let s='';const t={toString(){s+='a';return 'a'}}; `${t} ${s ? 1 : 2}${t}`;return s",'aa')
  assert.throws(Function(await print('`${Symbol()} ${missing?1:2}`')),TypeError)
})

test('constant methods use exact numeric digits and UTF-16 code units',async()=>{
  assert.equal(await print('return (-255).toString(16)'),'return "-ff";\n')
  assert.equal(await print('return (-0).toString(2)'),'return "0";\n')
  assert.equal(await print('return false.toString()'),'return "false";\n')
  assert.equal(await print("return '😀'.charCodeAt(1)"),'return 56832;\n')
  assert.equal(await print("return 'x'.charCodeAt(-1)"),'return NaN;\n')
  assert.equal(await print("return String.fromCharCode(55357,56832,65537+64)"),'return "😀A";\n')
  assert.equal(await print("return String.fromCharCode(0x1_0000_0041)"),'return "A";\n')
  await check("function f(String){return String.fromCharCode(65)} return f({fromCharCode(){return 'x'}})",'x')
  await check("function f(NaN){return 'x'.charCodeAt(2)} return f(3)",NaN)
  await check("let n=0;return [true.toString(++n),'x'.charCodeAt((n++,0)),n]",['true',120,2])
  await check("return String.fromCharCode(0xd800,65)",'\ud800A')
  assert.throws(Function(await print('return (5).toString(1)')),RangeError)
  assert.throws(Function(await print('return String.fromCharCode(2n)')),TypeError)
})

test('discarding a literal test cannot create a use strict directive',async()=>{
  await check("`${'use strict'?1:2}`;return this===undefined",false)
  await check("['use strict'];return this===undefined",false)
  await check("var x; x; 'use strict';return this===undefined",false)
})

test('delete of a unary value still applies ToNumeric before producing true',async()=>{
  for(const syntax of [true,false]) assert.equal(await print('delete (-x)',syntax),'delete -x;\n')
  assert.equal(await print('delete (1,-x)'),'delete -x;\n')
  await check('let n=0;const x={valueOf(){n++;return 1}};return [delete(-x),n]',[true,1])
  await check('const x=1;return delete(-x).missing',true)
  assert.throws(Function(await print('delete (-Symbol())')),TypeError)
})
