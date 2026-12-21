import assert from 'node:assert/strict'
import {test} from 'node:test'
import {transform, build, scanFirst} from '../index.mjs'

test('numeric separators belong between digits in the same run', async () => {
  for (const input of ['0_0', '08_0.1', '01_2', '1__2', '1_.2', '1._2', '.1_', '1_e2',
    '1e+_2', '1e1__2', '0b_1', '0o7_', '0x1_n', '0xA__B', '1_n']) {
    await assert.rejects(transform(input), {name:'SyntaxError', message:'Syntax error "_"'}, input)
  }
  const input = '[1_2.3_4, .0_1, 1e1_2, 08.0_1, 0xA_B, 0o1_2, 0B1_0]'
  assert.equal((await transform(input)).code, '[12.34, 0.01, 1e12, 8.01, 171, 10, 2];\n')
})

test('invalid numbers fail during lexing, including inside TS and JSX', async () => {
  for (const input of ['0b', '0X', '0o', '1e', '1.e+', '.1e-']) {
    await assert.rejects(transform(input), {name:'SyntaxError', message:'Unexpected end of file'}, input)
  }
  for (const [input, char] of [['0b012','2'], ['0o78','8'], ['0xG','G'], ['1e-+1','+'],
    ['1.0f','f'], ['0x1z','z'], ['1n2','2'], ['42$','$'], ['1e;',';']]) {
    await assert.rejects(transform(input), {name:'SyntaxError', message:'Syntax error "' + char + '"'}, input)
  }
  for (const [input,loader] of [['let n:0x = 0','ts'], ['<div x={0o8}/>','jsx'], ['<T>{1__2}</T>','tsx']]) {
    await assert.rejects(transform(input,{loader}), SyntaxError, input)
  }
  await assert.rejects(transform('1e\n'), {name:'SyntaxError', message:'Syntax error "\\x0A"'})
  await assert.rejects(transform('1e😀'), {name:'SyntaxError', message:'Syntax error "\\u{1f600}"'})
  await assert.rejects(transform('1__2',{preserveFormatting:true}), SyntaxError)
})

test('BigInt preserves significant digits and radix in expressions and binding keys', async () => {
  for (const input of ['00n', '089n', '0123n', '1.0n', '.2n', '1en', '1e2n']) {
    await assert.rejects(transform(input), {name:'SyntaxError', message:'Syntax error "n"'}, input)
  }
  assert.equal((await transform('let {1_2_3n: x,0x1_2_3n: y,"a": z}=o')).code,
    'let { 123n: x, 0x123n: y, "a": z } = o;\n')
  await assert.rejects(transform('let {2n}=o'), SyntaxError)
  const input = 'export const list=[9_007_199_254_740_993n,0B00_101n,0o1_2n,0xF_f_Fn,0n]'
  const {code} = await transform(input,{minify:true})
  assert.equal(code,'export const list=[9007199254740993n,0B00101n,0o12n,0xFfFn,0n];\n')
  assert.deepEqual((await import('data:text/javascript,' + encodeURIComponent(code))).list,
    [9007199254740993n,5n,10n,4095n,0n])
})

test('legacy octal ends before property access, non-octal decimal permits fraction and exponent', async () => {
  const input = 'let {0123:x}=obj; ({0123:4}); [0123,00,018.2,009e3,01.toString()]'
  assert.equal((await transform(input)).code,
    'let { 83: x } = obj;\n({ 83: 4 });\n[83, 0, 18.2, 9e3, 1 .toString()];\n')
  assert.equal((await transform('01289.345')).code, '1289.345;\n')
  await assert.rejects(transform('01.2'), SyntaxError)
  await assert.rejects(transform('01e2'), SyntaxError)
  assert.equal((await transform('return [0o123, 0x53, 8.99]', {minify:true})).code,'return[83,83,8.99];\n')
})

test('legacy octal early errors respect directive boundaries, strict classes and module code', async () => {
  for (const input of ['"use strict"; 0123', '"first"\n"use strict"\n08.1', '"use strict"; !01',
    'function f(){"use strict";return 07}', 'const f=function(){"use strict"; 08}',
    'const f=()=>{"use strict"; 09}', '({m(){"use strict"; 07}})', 'class C { x=07 }',
    'class C extends (01) {}', 'class C {m(){return 012}}', '01;export {}', 'import "x";08']) {
    await assert.rejects(transform(input), /Legacy octal literals cannot be used in strict mode/, input)
  }
  await assert.rejects(build({files:{'entry.js':'export const x=01'},entryPoints:['entry.js']}),SyntaxError)
  for (const input of ['function f(){"use strict"} 0123', '{"use strict"; 0123}',
    '0;"use strict";0123', '"use strict"+suffix;0123', '"use str\\x69ct";0123']) {
    assert.match((await transform(input)).code, /83;/, input)
  }
})

test('strict directives validate parameter lists and import.meta selects module code', async () => {
  for (const input of ['function f(a=01){"use strict"}', 'const f=function({01:x}){"use strict"}',
    'const f=(a=0123)=>{"use strict"}', '({m(a=08){"use strict"}})', 'class C {m([x]){"use strict"}}',
    'function f(...items){"first";"use strict"}']) {
    await assert.rejects(transform(input), /non-simple parameter list/, input)
  }
  await assert.rejects(transform('const a=import.meta.url;01'), /Legacy octal literals/)
  assert.match((await transform('const a=obj.import.meta;01')).code, /1;/)
  assert.match((await transform('function f(a=01){void 0;"use strict"}')).code, /a = 1/)
  assert.match((await transform('function f(a:{foo:number}){"use strict"}',{loader:'ts'})).code, /f\(a\)/)
})

test('long literals retain their value across radix rounding and decimal exponent cancellation', async () => {
  const input = '[' + '0'.repeat(130) + '123,0b1' + '0'.repeat(128) + ',1' + '0'.repeat(512) + 'e-512]'
  const long = (await transform(input)).code
  assert.match(long, /^\[83, /)
  assert.deepEqual(new Function('return ' + long)(),[83,3.402823669209385e38,1])
  const source = 'return [0x20_0000_0000_0001,0x20_0000_0000_0003,5e-324,1e-325,1e309]'
  const {code} = await transform(source,{minify:true})
  assert.deepEqual(new Function(code)(),[9007199254740992,9007199254740996,5e-324,0,Infinity])
})

test('first-token inspection distinguishes rounded Number and unrounded BigInt before later errors', async () => {
  assert.deepEqual(await scanFirst('/*ok*/ 9_007_199_254_740_993 1e'), {kind:'number',value:9007199254740992,warnings:[]})
  assert.deepEqual(await scanFirst('9_007_199_254_740_993n 1e'), {kind:'bigint',value:'9007199254740993',warnings:[]})
  assert.deepEqual(await scanFirst('0X00_FFn'), {kind:'bigint',value:'0X00FF',warnings:[]})
  assert.deepEqual(await scanFirst('0123.456'), {kind:'number',value:83,warnings:[]})
  assert.deepEqual(await scanFirst('1e309'), {kind:'number',value:Infinity,warnings:[]})
  await assert.rejects(scanFirst('0o78'), {name:'SyntaxError',message:'Syntax error "8"'})
})

test('the standalone esbuild lexer commits to an integer when a leading zero is followed by an octal digit',async()=>{
  assert.deepEqual(await scanFirst(' /* leading */ 01289.345'),{kind:'number',value:1289,warnings:[]})
  assert.deepEqual(await scanFirst('008.9'),{kind:'number',value:8,warnings:[]})
  assert.deepEqual(await scanFirst('0987.6543'),{kind:'number',value:987.6543,warnings:[]})
  await assert.rejects(scanFirst('018e3'),{name:'SyntaxError',message:'Syntax error "e"'})
  const source='return [01289.345,008.9,018e3]'
  assert.deepEqual(Function((await transform(source)).code)(),[1289.345,8.9,18000])
  await assert.rejects(transform('"use strict"; 018.3'),SyntaxError)
})
