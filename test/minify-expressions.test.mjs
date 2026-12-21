import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform} from '../index.mjs'

const syntax = {minifySyntax:true}
const compact = {minifySyntax:true,minifyWhitespace:true}

test('minifySyntax folds small arithmetic according to precedence and keeps larger spellings', async () => {
  const input = 'x = [3 + 6, 8 - 4 * 3, (1 + 2) * 3, 3 / 6, 3 % 6, 3 ** 6, 256 * 10, +"-123", ~5]'
  assert.equal((await transform(input,syntax)).code,
    'x = [9, -4, 9, 3 / 6, 3 % 6, 3 ** 6, 256 * 10, -123, -6];\n')
  assert.equal((await transform('x=2+3*4',{minifyWhitespace:true,minifySyntax:false})).code,'x=2+3*4;\n')
  assert.equal((await transform('x=2+3*4',compact)).code,'x=14;\n')
})

test('bitwise conversion truncates modulo 2^32 and masks the shift count', async () => {
  const input = 'x=[10 << 16,10 << 17,10 >> 33,-10 >> 1,-123 >>> 6,-1 >>> 0,3 & 6,3 | 6,3 ^ 6,4294967297.9 | 0,~1e100,~-0]'
  assert.equal((await transform(input,syntax)).code,
    'x = [655360, 10 << 17, 5, -5, 67108862, -1 >>> 0, 2, 7, 5, 1, -1, -1];\n')
})

test('Number operations preserve negative zero, NaN, infinities and shadowed names', async () => {
  const input = 'function f(Infinity,NaN,undefined){return [1/-0,0/0,Infinity+NaN,+undefined]} return [f(2,3,4),0 * -1,-0 + -0,-0 - -0,1 / -0,-1 / -0,0 / 0,~(1/0)]'
  for (const options of [syntax,compact]) {
    const {code} = await transform(input,options)
    assert.deepEqual(new Function(code)(),[[-Infinity,NaN,5,4],-0,-0,0,-Infinity,Infinity,NaN,-1])
  }
  const {code}=await transform('const f=undefined=>!undefined;return [f(1),f(0)]',compact)
  assert.deepEqual(new Function(code)(),[false,true])
})

test('string comparisons use UTF-16 code units and logical negation preserves NaN behavior', async () => {
  const input = 'return ["𐙩" < "ﬡ", "a" >= "ab", "ä" > "z", 3<=6, NaN<=0,!(0/0 < 2),!!(1<2),1!==true]'
  const {code}=await transform(input,compact)
  assert.doesNotMatch(code,/𐙩|ﬡ|ä/)
  assert.deepEqual(new Function(code)(),[true,false,true,true,false,true,true,true])
})

test('string concatenation folds primitives without converting unknown objects early', async () => {
  const {code}=await transform('x=[""+false,true+"",""+null,""+123_456n,""+undefined,""+typeof value,typeof value+""]',syntax)
  assert.equal(code,'x = ["false", "true", "null", "123456", "undefined", typeof value, typeof value];\n')
  const source = 'let order="";const obj={valueOf(){order+="x";return 1}};function y(){order+="y";return 2}return [obj+""+y(),order,1+true+"",false+1+"",true+"5"+true]'
  assert.deepEqual(new Function((await transform(source,compact)).code)(),['12','xy','2','1','true5true'])
})

test('logical folding discards only unreachable operations and retains value references', async () => {
  const input = 'let n=0;const obj={f(){return this}};return [0&&++n,1||++n,0??++n,false||++n,true&&++n,null??++n,n,(true&&obj.f)()===globalThis]'
  const {code}=await transform(input,compact)
  assert.deepEqual(new Function(code)(),[0,1,0,1,2,3,3,true])
  assert.match(code,/return\[0,1,0,/)
  const type=await transform('return typeof (true && missingName)',compact)
  assert.throws(new Function(type.code),ReferenceError)
  const del=await transform('const o={p:1};delete (true&&o.p);return o.p',compact)
  assert.equal(new Function(del.code)(),1)
})

test('mixed numeric kinds, symbol conversion and object coercion still throw or invoke user code', async () => {
  for (const input of ['return 1n+2','return +1n','return 1n>>>0n','return ""+Symbol()']) {
    const {code}=await transform(input,compact)
    assert.throws(new Function(code),TypeError)
  }
  const input = 'let n=0; const o={valueOf(){n++;return 5}}; return [o+2, +o, o<10, n]'
  assert.deepEqual(new Function((await transform(input,compact)).code)(),[7,5,true,3])
})

test('boolean reductions keep relational NaN semantics and comparison precedence', async () => {
  const input='function f(x,y){return [!(x===y),!!(x===y),!(x<y),!!(x<y),!x===false,true!==!x,!x===!y,typeof y==="number",+x===0,2*!(x===y)]} return f(0,NaN)'
  const {code}=await transform(input,compact)
  assert.deepEqual(new Function(code)(),[true,false,true,false,false,false,true,true,true,2])
  assert.match(code,/x!==y/)
  assert.match(code,/!\(x<y\)/)
  assert.match(code,/2\*\(x!==y\)/)
  assert.match(code,/typeof y=="number"/)
  assert.match(code,/\+x==0/)
  const bigint = await transform('return [-1n===-1, +(2)===2, !1!==false]',compact)
  assert.deepEqual(new Function(bigint.code)(),[false,true,false])
})

test('global constants remain writable references and local bindings are not captured', async () => {
  for (const name of ['Infinity','undefined','NaN']) {
    const src = 'function f(' + name + '){return [' + name + ' + 1,!' + name + ']} return f(2)'
    assert.deepEqual(new Function((await transform(src,compact)).code)(),[3,false])
  }
  const {code}=await transform('return [delete (undefined),Infinity++,NaN=1]',compact)
  assert.match(code,/delete undefined/)
  assert.equal(new Function((await transform('return delete (undefined)',compact)).code)(),false)
  assert.match(code,/Infinity\+\+/)
  assert.match(code,/NaN=1/)
  const throwing='let read=0;const x={get y(){read++;return false}};return [!x.y===false,true!==!x.y,read]'
  assert.deepEqual(new Function((await transform(throwing,compact)).code)(),[false,false,2])
})

test('folded negative exponents keep short decimal spelling', async () => {
  const {code}=await transform('return [-1e100,-1e-100,-5e-324]',compact)
  assert.equal(code,'return[-1e100,-1e-100,-5e-324];\n')
  assert.deepEqual(new Function(code)(),[-1e100,-1e-100,-5e-324])
})

test('destructuring, escaped bindings and temporal dead zones block global substitution', async () => {
  const input='function f({x:Infinity=1}={},undefined=2,\\u004eaN=3){return [Infinity,!undefined,NaN,1/0,0/0]} return f()'
  const {code}=await transform(input,compact)
  assert.deepEqual(new Function(code)(),[1,false,3,Infinity,NaN])
  const tdz='return typeof value === "undefined"; let value'
  assert.throws(new Function((await transform(tdz,compact)).code),ReferenceError)
})
