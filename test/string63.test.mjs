import assert from 'node:assert/strict'
import { test } from 'node:test'
import { printParsed, transformSync } from '../index.mjs'

const optimize = source => transformSync(source, { minifySyntax: true }).code
const parsed = async source => (await printParsed(source, { minifySyntax: true })).code

test('literal member accesses are adjacent in readable output, unlike array expressions', () => {
  assert.equal(transformSync("letter = 'word'[i]; found = /[x]/[key]").code,
    'letter = "word"[i];\nfound = /[x]/[key];\n')
  assert.equal(transformSync("var [a] = ['cat'[1]]; return [a]").code,
    'var [a] = ["cat"[1]];\nreturn [a];\n')
  assert.equal(Function(transformSync("let n=0;return ['ant'[n++],n]").code)().join(':'), 'a:1')
  assert.throws(Function(transformSync('"use strict"; "word"[2] = 0').code), TypeError)
})

test('nested untagged templates join cooked text after primitive constant folding', async () => {
  assert.equal(await parsed('value = `[${4 + `x${2}y` + 5}]`'), 'value = `[4x2y5]`;\n')
  assert.equal(await parsed('value = `[${`y${true}`}:${6 * 7}]`'), 'value = `[ytrue:42]`;\n')
  assert.equal(await parsed('value = `[${`a`}${`b`}${`c`}]`'), 'value = `[abc]`;\n')
  assert.equal(Function(optimize('return `a${`$`}{missing}${`\\``}z`'))(), 'a${missing}`z')
  assert.equal(Function(optimize('return `[${`\\uD800`}]`'))(), '[\uD800]')
})

test('template folding leaves nonconstant conversions and abrupt completions in place', () => {
  const src = 'let seen=[];let x={[Symbol.toPrimitive](hint){seen.push(hint);return "v"}};' +
    'let y=`[${`(${x})`}:${(seen.push(1),2)}]`;return [y,...seen]'
  assert.deepEqual(Function(optimize(src))(), ['[(v):2]', 'string', 1])
  assert.throws(Function(optimize('return `a${`b${Symbol()}`}c`')), TypeError)
  assert.throws(() => optimize('return `a${`\\uZZZZ`}`'), SyntaxError)
  assert.equal(Function(optimize('function f(undefined){return `a${`b${undefined}`}`} return f(11)'))(), 'ab11')
})

test('minified complete templates use the cheapest quote without introducing a directive', () => {
  assert.equal(optimize('let text = `first\n\\${last}`'), 'let text = "first\\n${last}";\n')
  assert.equal(optimize('let text = `a\nb`'), 'let text = `a\nb`;\n')
  assert.equal(Function(optimize('`use strict`;return this'))(), globalThis)
  assert.equal(Function(optimize('return `a\n\\${b}${7}\\${c}`'))(), 'a\n${b}7${c}')
  assert.equal(Function(optimize('return String.raw`a\\n\\${b}`'))(), 'a\\n\\${b}')
})

test('private tagged calls distinguish a direct receiver from an unbound reference', () => {
  const source = 'class Box{#tag(parts){return [this instanceof Box,parts.raw[0]]}' +
    'read(){return [this.#tag`a\\n`,(0,this.#tag)`b\\t`]}}return new Box().read()'
  const result = transformSync(source, { target: 'es2015', minifySyntax: true })
  assert.deepEqual(Function(result.code)(), [[true, 'a\\n'], [false, 'b\\t']])
})

test('folding uses literal flag order while calls with arguments keep their effects', () => {
  assert.deepEqual(Function(optimize("let n=0;return [''+/ab/yi,/ab/yi+'',/ab/yi.toString(n++),n]"))(),
    ['/ab/yi', '/ab/yi', '/ab/iy', 1])
})
