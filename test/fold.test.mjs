import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform, build} from '../index.mjs'

const load = text => import('data:text/javascript,'+encodeURIComponent(text))

test('folds primitive comparisons without confusing coercion, signed zero and NaN', async()=>{
  const source = 'export const v=[-0===0,NaN===NaN, true===1, true==1, null==undefined, undefined!==null, null==false, 0n===0, 12n===1_2n];'
  const {code} = await transform(source,{minifyWhitespace:true})
  assert.equal(code,'export const v=[true,false,false,true,true,true,false,false,true];\n')
  assert.deepEqual((await load(code)).v,[true,false,false,true,true,true,false,false,true])
})

test('folds constant string and unary expressions and leaves tagged template raw text intact',async()=>{
  const input = 'export const values=[typeof null, typeof (x=>x), !!"x", !false, null??42, "a"+"b"+3, "x"==="\\x78"];'
  const {code}=await transform(input,{minifyWhitespace:true})
  assert.equal(code,'export const values=["object","function",true,true,42,"ab3",true];\n')
  assert.deepEqual((await load(code)).values,['object','function',true,true,42,'ab3',true])
  const tick=String.fromCharCode(96)
  const tagged='const raw = tag'+tick+'\\8'+tick+';\n'
  assert.equal((await transform(tagged)).code,tagged)
})

test('preserves dynamic lookup, side effects, call receivers and directive boundaries', async()=>{
  const src = 'function f(undefined,NaN,Infinity){return [typeof undefined,NaN===NaN,!Infinity]} let n=0; const obj={m(){return this}}; export const result=[f(1,2,0),(1&&obj.m)(), 0 && ++n, ++n && 4, n];'
  for (const minify of [true,false]) {
    const {code}=await transform(src,{minify})
    assert.deepEqual((await load(code)).result,[[ "number",true,true],undefined,0,4,1])
  }
  const {code} = await transform('"use " + "strict"; function read(){return this} return read();',{minify:true})
  assert.equal(new Function(code)(),globalThis)
  const exact = 'const x = "a" + "b";\n'
  assert.equal((await transform(exact,{preserveFormatting:true})).code,exact)
})

test('decimal and radix literals print concisely without changing runtime numbers', async()=>{
  const src='export const numbers = [1e-2, 12e-3, 0.001, 1000, 0xff, 0x1_0000_0001, 1e100, 0.12345678901234567, -0, 1_000n];'
  const {code}=await transform(src,{minify:true})
  assert.match(code,/\[\.01,\.012,\.001,1e3,255,4294967297,1e100,/)
  assert.deepEqual((await load(code)).numbers,[0.01,0.012,0.001,1000,255,4294967297,1e100,0.12345678901234567,-0,1000n])
  const files={'main.ts':'export const answer = ("4" + 2) === "42";'}
  const result=await build({files,entryPoints:['main.ts']})
  assert.equal((await load(result.outputFiles[0].text)).answer,true)
})

test('merges literal edges without changing substitution order or creating new substitutions', async()=>{
  const src = 'let n=0; export const value = "a" + `b${++n}c` + `d${++n}e` + "f";'
  const {code} = await transform(src)
  assert.match(code, /\x60ab\$\{\+\+n\}cd\$\{\+\+n\}ef\x60/)
  assert.equal((await load(code)).value, 'ab1cd2ef')
  const tricky = 'const s="start"; export const result=[s+"a"+"b", `$`+"{missing}", "\\x60"+`\\\\`, "</Sc"+"RiPt>", "a"+`\\0`+"1"];'
  const output = (await transform(tricky,{minify:true})).code
  assert.match(output, /s\+"ab"/)
  assert.doesNotMatch(output, /<\/script/i)
  assert.deepEqual((await load(output)).result,['startab','${missing}','`\\','</ScRiPt>','a\x001'])
  const tagged = 'function tag(v){return v.raw[0]} export const value=tag`a\\n`+`b\\n`;'
  assert.equal((await load((await transform(tagged)).code)).value,'a\\nb\n')
})

test('prints template line endings and preserves tagged raw separators', async()=>{
  const {code}=await transform('const x=`a\r\nb\\n${1}c\r\u2028`; const y=tag`d\r\ne\\n\u2029`;')
  assert.equal(code,'const x = `a\nb\n${1}c\n\\u2028`;\nconst y = tag`d\ne\\n\u2029`;\n')
  assert.equal((await transform('function f(){return\u2028x}')).code, 'function f() {\n  return;\n  x;\n}\n')
  await assert.rejects(transform('const x=`a${1+}`'), {name:'SyntaxError',message:'Unexpected "}"'})
})

test('formats single arrow parameters and separates async from its parameter list', async()=>{
  const source = 'const a=x=>x;const b=async x=>x;const c=async (x,y)=>x+y;async(1);'
  assert.equal((await transform(source)).code,'const a = (x) => x;\nconst b = async (x) => x;\nconst c = async (x, y) => x + y;\nasync(1);\n')
  assert.equal((await transform(source,{preserveFormatting:true})).code,source)
})

test('keeps object coercion before a later substitution and uses JS number-to-string rounding', async()=>{
  const input='let order="";const obj={valueOf(){order+="x";return 1}};function y(){order+="y";return 2}export const r=[obj+"a"+`b${y()}`,order,1000000000000000.25+"!"];'
  const {code}=await transform(input,{minify:true})
  assert.deepEqual((await load(code)).r,['1ab2','xy','1000000000000000.2!'])
  assert.equal((await transform('const a=`\\0${0}\\0`;')).code,'const a = `\\0${0}\\0`;\n')
})
