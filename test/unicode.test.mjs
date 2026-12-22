import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build, transform, scanFirst} from '../index.mjs'

const evaluate = code => import('data:text/javascript,' + encodeURIComponent(code))

test('Unicode identifiers keep lexical boundaries in both printing modes', async () => {
  const source = 'const π=84; function 半(𠀀){return 𠀀 / 2} export const 结果=半(π);'
  for (const minify of [false,true]) {
    const {code} = await transform(source,{minify,charset:'utf8'})
    if (minify) assert.equal(code,'const π=84;function 半(𠀀){return 𠀀/2}export const 结果=半(π);\n')
    assert.equal((await evaluate(code)).结果,42)
  }
  assert.equal((await transform('/a/ in obj; π / /a/.test(x)',{minifyWhitespace:true,charset:'utf8'})).code,
    '/a/ in obj;π/ /a/.test(x);\n')
  assert.equal((await transform('const π=2; π(3); π[0]; π++',{charset:'utf8'})).code,
    'const π = 2;\nπ(3);\nπ[0];\nπ++;\n')
})

test('ID_Continue marks, joiners and other start characters preserve distinct spellings', async () => {
  const input = 'const é=1,e\u0301=2,$π=3,_𠀀=4,a\u200c=5,b\u200d=6,℘=7; export const r=[é,e\u0301,$π,_𠀀,a\u200c,b\u200d,℘]'
  const {code} = await transform(input,{minify:true})
  assert.deepEqual((await evaluate(code)).r,[1,2,3,4,5,6,7])
  assert.equal((await transform('let 名・字=1;名・字++',{minify:true,charset:'utf8'})).code,'let 名・字=1;名・字++;\n')
})

test('a digit, combining mark, joiner or emoji cannot start an identifier', async () => {
  for (const s of ['\u0301x','\u200cπ','\u200dπ','٢abc','・x','😀','x😀','1π','0x42𠀀','class A{#😀}']) {
    await assert.rejects(transform(s), SyntaxError, s)
  }
  await assert.rejects(scanFirst('1π'), {name:'SyntaxError', message:'Syntax error "\\u{3c0}"'})
})

test('ECMAScript space separators and BOM separate identifiers without triggering ASI', async () => {
  const {code} = await transform('\ufeffconst\u00a0π=42;function f(){return\u3000π} export\u2003const\u202fr=f()', {minify:true})
  assert.equal((await evaluate(code)).r,42)
  await assert.rejects(transform('const\u0085π=42'),SyntaxError)
  await assert.rejects(transform('const\u180eπ=42'),SyntaxError)
})

test('Unicode private fields, type parameters and TSX expressions retain references', async () => {
  const source = 'class 箱 { #数=40; 加(值:number){return this.#数+值} } const 同=<元,>(值:元)=>值; export const 结果=同(new 箱().加(2))'
  const {code} = await transform(source,{loader:'tsx',minify:true})
  assert.equal((await evaluate(code)).结果,42)
  const mapped = await transform('let 𠀀 = 1;', {minify:true,sourcemap:true,charset:'utf8'})
  assert.equal(JSON.parse(mapped.map).mappings,'AAAA,IAAI,GAAK')
})

test('module records and tree shaking preserve Unicode imports and exports', async () => {
  const files = {
    'math.js':'export const π=40; export const 空=99;',
    'entry.js':'import {π as 值} from "./math"; const 无=0; export const 结果=值+2;'
  }
  const {outputFiles} = await build({files,entryPoints:['entry.js'],minify:true})
  const code = outputFiles[0].text
  assert.doesNotMatch(code, /空|无/)
  assert.equal((await evaluate(code)).结果,42)
})

test('identifier Unicode escapes are decoded once and retain binding identity', async () => {
  const src=String.raw`const \u{10400}=40;const a\u0062=2;export {ab,𐐀}`
  for (const minify of [false,true]) {
    const {code}=await transform(src,{minify})
    const mod=await evaluate(code)
    assert.equal(mod.ab,2)
    assert.equal(mod.𐐀,40)
  }
  assert.deepEqual(await scanFirst(String.raw`t\u0065\u{73}t+`),{kind:'identifier',value:'test',warnings:[]})
  for (const src of [String.raw`a\u{00.`,String.raw`a\u00.`,String.raw`\u{30}x`,String.raw`x\u{110000}`,String.raw`x\uD800`]) {
    await assert.rejects(scanFirst(src),SyntaxError)
    await assert.rejects(transform(src),SyntaxError)
  }
  const data=await transform(String.raw`const a='\u0061'; /* \u */ const r=/\u0061/;`)
  assert.equal(data.code,String.raw`const a = "a";
const r = /\u0061/;
`)
})

test('the lexical grammar only recognizes a hashbang at the beginning',async () => {
  const code='#!/usr/bin/env node\nconst result=6*7'
  assert.deepEqual(await scanFirst(code),{kind:'hashbang',value:'#!/usr/bin/env node',warnings:[]})
  assert.equal((await transform(code,{minifyWhitespace:true})).code,'#!/usr/bin/env node\nconst result=6*7;\n')
  await assert.rejects(transform(' '+code),SyntaxError)
})
