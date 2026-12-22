import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform, scanFirst } from '../index.mjs'

const print = async (input, options) => (await transform(input, options)).code

test('JS string values keep UTF-16 units across Unicode escapes and line continuations', async () => {
  const code = await print("let x='\\uD808\\uDFAB\\uDFAB\\uD808X\\u{10402}\\u{d800}'",{charset:'utf8'})
  assert.equal(code, 'let x = "𒎫\\uDFAB\\uD808X𐐂\\uD800";\n')
  assert.equal(Function(code + 'return x')(), '\u{123AB}\uDFAB\uD808X\u{10402}\uD800')
  assert.equal(await print("let x='\\xF0\\x9F\\x8D\\x95'",{charset:'utf8'}), 'let x = "ð\x9F\x8D\x95";\n')
  assert.equal(await print("let x='a\\\r\nb\\\nc\\\rd\\\u2028e\\\u2029f'"), 'let x = "abcdef";\n')
  assert.equal(await print("x='\u2028\u2029\uFEFF'"), 'x = "\\u2028\\u2029\\uFEFF";\n')
})

test('quote choice and control escapes avoid backreferences, legacy octal and interpolation', async () => {
  assert.equal(await print("let x='\\x27\\x22'"), "let x = \x60'\"\x60;\n")
  assert.equal(await print("let x='\\0!\\x001\\x07\\b\\t\\v\\f\\r\\n\\x1b'"), 'let x = "\\0!\\x001\\x07\\b\t\\v\\f\\r\\n\\x1B";\n')
  assert.equal(await print("x='\\7\\08\\9\\400\\777'"), 'x = "\\x07\\x0089 0?7";\n')
  const code = await print("return '\\x27\\x27\\x22\\x22$\x7bmissing}'")
  assert.equal(Function(code)(), "''\"\"\x24{missing}")
  assert.equal(await print("const a='a\\nb'", {minifySyntax:true}), 'const a = \x60a\nb\x60;\n')
})

test('strict directives, module specifiers and literal keys stay in the StringLiteral grammar', async () => {
  for (const minify of [false, true]) {
    const sloppy = await print('"use str\\x69ct"; return this', {minify})
    assert.equal(Function(sloppy)(), globalThis)
    const strict = await print('"\\x27\\x22"; "use strict"; return this', {minify})
    assert.equal(Function(strict)(), undefined)
    const keys = await print('const o={"\\x27\\x22":true}; return [o?.["\\x27\\x22"], false]', {minify})
    assert.deepEqual(Function(keys)(), [true, false])
    const specifier = await print('import "\\x27\\x22"', {minify})
    assert.doesNotMatch(specifier, /\x60/)
  }
})

test('malformed escapes fail before folding and tagged template raw pieces are never decoded', async () => {
  for (const source of ["'\\xq0'", "'\\u{}'", "'\\u123'", "'\\u{110000}'", "'use strict'; '\\8'",
    "'\\001'; 'use strict'", "export {}; '\\08'", "\x60\\unicode\x60", "\x60\x24{x}\\01\x60"]) {
    await assert.rejects(print(source), SyntaxError, source)
  }
  const raw = 'tag\x60\\unicode\x24{x}\\01\x60;\n'
  assert.equal(await print(raw), raw)
  assert.equal(await print("'use strict'; '\\\\01'"), '"use strict";\n"\\\\01";\n')
})

test('inline script boundaries are protected after decoding, folding and operator spacing', async () => {
  assert.equal(await print("x='</Sc\\x52iPt>'"), 'x = "<\\/ScRiPt>";\n')
  assert.equal(await print('x=1 << /SCRIPT/.test(y)', {minifyWhitespace:true}), 'x=1<< /SCRIPT/.test(y);\n')
  assert.equal(await print('x=1 < / script/.test(y)', {minifyWhitespace:true}), 'x=1</ script/.test(y);\n')
  const code = await print("return ['</s'+'cript>',\x60</SCript\x24{1}</scripT>\x60,'</ script>','<script>']", {minify:true})
  assert.doesNotMatch(code, /<\/script/i)
  assert.deepEqual(Function(code)(), ['</script>', '</SCript1</scripT>', '</ script>', '<script>'])
})

test('legal comments are scanned only between tokens and re-indented across line terminators', async () => {
  assert.equal(await print('//! </sCRipt\n//! /script\n/*! </Script */'), '//! <\\/sCRipt\n//! /script\n/*! <\\/Script */\n')
  assert.equal(await print('fn()\r\n    /*!\r\n     * @license\u2029     */'), 'fn();\n/*!\n * @license\n */\n')
  assert.equal(await print('function f(){//! note\nx() /*! @preserve */}'), 'function f() {\n  //! note\n  x();\n  /*! @preserve */\n}\n')
  assert.equal(await print('x="//!"; /* ordinary */ y="/* @license */"'), 'x = "//!";\ny = "/* @license */";\n')
  const exact=' /* @license raw */\nlet x = \'\\x41\'\n'
  assert.equal(await print(exact, {preserveFormatting:true}), exact)
})

test('ASCII output uses scalar escapes for astral text and preserves isolated surrogates', async () => {
  const options={charset:'ascii'}
  assert.equal(await print("let π='äπ🐈\\uDC01'", options), 'let \\u03C0 = "\\xE4\\u03C0\\u{1F408}\\uDC01";\n')
  const code=await print('return [\x60π\x24{1}貓\x60, String.raw\x60π\x24{2}\\uABCD\x60]', options)
  assert.match(code,/\\u03C0.*\\u8C93/)
  assert.deepEqual(Function(code)(), ['π1貓', 'π2\\uABCD'])
})

test('astral property names use literal keys without changing receivers or optional calls', async () => {
  assert.equal(await print('0 .𐀀',{charset:'utf8'}), '0["𐀀"];\n')
  assert.equal(await print('x?.𐀀', {charset:'ascii'}), 'x?.["\\u{10000}"];\n')
  assert.equal(await print('({𐀀})',{charset:'utf8'}), '({ "𐀀": 𐀀 });\n')
  const source = 'let 𐀀=41; const o={𐀀, 𐀁(){return this.𐀀+1}}; return [o?.𐀁(), null?.𐀀, true ? 𐀀 : 0]'
  for (const options of [{}, {minify:true}, {charset:'ascii'}]) {
    assert.deepEqual(Function(await print(source, options))(), [42, undefined, 41])
  }
})

test('legal comments survive folding and control flow without duplication or swallowed terminators', async () => {
  const source = 'let n=0; if(flag){/*! keep */n++;/*! keep */n+=2}else{//! </script>\nn--} return n'
  for (const options of [{}, {minify:true}, {minifySyntax:true}]) {
    const code = await print(source, options)
    assert.equal(code.split('/*! keep */').length, 3)
    assert.equal(code.split('//! <\\/script>').length, 2)
    assert.equal(Function('flag',code)(true), 3)
    assert.equal(Function('flag',code)(false), -1)
  }
  const folded = await print('return typeof function(){//! note\nreturn 1;}+"!"', {minifySyntax:true})
  assert.match(folded,/\/\/! note\n/)
  assert.equal(Function(folded)(), 'function!')
  assert.equal(await print('if (x) // omitted\nrun()'), 'if (x)\n  run();\n')
})

test('only cooked template parts are normalized across nested tagged substitutions', async () => {
  const source = 'return String.raw\x60a\\t\x24{\x60b\\t\x24{1}c\\t\x60}d\\n\x60'
  const privateField = 'class C { #𐀀=7; m(){return this.#𐀀} } return new C().m()'
  for (const options of [{}, {minify:true}, {charset:'ascii'}]) {
    assert.equal(Function(await print(source,options))(), 'a\\tb\t1c\td\\n')
    assert.equal(Function(await print(privateField,options))(),7)
    const comment = await print("return '\\x3C!--<script>INNER</script>'", options)
    assert.doesNotMatch(comment,/<!--|<\/script/i)
    assert.equal(Function(comment)(), '<!--<script>INNER</script>')
  }
})

test('the string lexer exposes complete UTF-16 values and stops at the closing quote', async () => {
  const source = "/* ok */'a\\0\\n\\u{10000}\\uDF00\\uD901\\xEF' '\\xQ'"
  assert.deepEqual(await scanFirst(source), {kind:'string', value:'a\0\n𐀀\uDF00\uD901ï', warnings:[]})
  assert.deepEqual(await scanFirst('"\\uD800"'), {kind:'string', value:'\uD800', warnings:[]})
  assert.deepEqual(await scanFirst("'\\uDC00'"), {kind:'string', value:'\uDC00', warnings:[]})
  for (const [input,message] of [
    ["'\\xF'", "Syntax error \"'\""],
    ["'\\xG0'", 'Syntax error "G"'],
    ['"\\u123"', "Syntax error '\"'"],
    ["'\\u{}'", 'Syntax error "}"'],
    ["'\\u{110000}'", 'Unicode escape sequence is out of range'],
    ["'1\\\n\r2'", 'Unterminated string literal'],
    ["'\\", 'Unterminated string literal'],
  ]) await assert.rejects(scanFirst(input), {name:'SyntaxError',message})
})
