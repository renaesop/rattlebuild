import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSync, transformSync } from '../index.mjs'

function bundle(lib, names, expr, options = {}) {
  const result = buildSync({
    entryPoints: ['main.js'], bundle: true, format: 'esm', target: 'es2022', write: false,
    files: {
      'main.js': 'import {' + names + '} from "./lib"; export const result=' + expr,
      'lib.js': lib,
    },
    ...options,
  })
  return result.outputFiles[0].text
}
const load = code => import('data:text/javascript,' + encodeURIComponent(code))

test('the same export-only module can require all, some, then all declarations', async () => {
  const lib = 'export const a=12,b=13; export function value(x){return a+x}'
  const all = () => bundle(lib, 'a,b,value', 'value(a+b)')
  const first = all()
  assert.equal((await load(first)).result, 37)
  const subset = bundle(lib, 'value', 'value(2)')
  assert.equal((await load(subset)).result, 14)
  assert.doesNotMatch(subset, /\bb\s*=\s*13/)
  assert.equal(all(), first)
  const mapped = bundle(lib, 'value', 'value(2)', {sourcemap: 'inline'})
  assert.match(mapped, /sourceMappingURL=data:/)
  assert.equal((await load(mapped)).result, 14)
})

test('local names, effects, imported aliases and definitions still go through linking', async () => {
  const lib = 'let n=0; const dead=77; n++; export function f(){return n+VALUE}'
  for (const n of [10, 20]) {
    const code = bundle(lib, 'f as read', 'read()', {define: {VALUE: String(n)}})
    assert.equal((await load(code)).result, n+1)
  }
  const code = bundle('export function result(){return 9}', 'result as read', 'read()')
  assert.equal((await load(code)).result, 9)
})

test('modern JS still lowers disposal, unsupported regex flags and nested functions', () => {
  const print = input => transformSync(input, {target: 'es2022'}).code
  assert.match(print('export function f(){using x=open();return x.a}'), /__using\(/)
  assert.match(print('export const p=/[ab]/v'), /new RegExp\("\[ab\]", "v"\)/)
  assert.throws(() => print('export const p=/x/gg'), /Duplicate flag/)
  assert.match(print('export function f(x){if(x){function g(){return 1}return g()}}'), /let g = function/)
  assert.match(print('export function f(x){ { x.export\nfunction g(){return 1} return g()} }'), /x\.export;/)
})

test('decimal shortcuts preserve rounding, exponent choices, separators and bigint', () => {
  const source = '[0,1,111111111111,1000,10000000,9007199254740993,123_123,0x10,1.20,12n]'
  assert.equal(transformSync(source).code, '[0, 1, 111111111111, 1e3, 1e7, 9007199254740992, 123123, 16, 1.2, 12n];\n')
  assert.throws(() => transformSync('"use strict"; 012'), /octal/)
})

test('a short or saturated byte-pair filter cannot suppress diagnostics or Unicode names', async () => {
  for (const prefix of ['', '/* ' + Array.from({length: 94}, (_, i) => 'a' + String.fromCharCode(i+32)).join('') + ' */\n']) {
    assert.ok(transformSync(prefix + 'x === NaN').warnings.some(w => w.id === 'equals-nan'))
    assert.ok(transformSync(prefix + 'typeof foo === "wrong"').warnings.some(w => w.id === 'impossible-typeof'))
    assert.throws(() => transformSync(prefix + '"use strict"; with (obj) {}'), /strict mode/)
    const code = bundle(prefix + 'export const 变量 = 3+4*5; export const π = 9 >>> 1', '变量,π', '变量+π')
    assert.equal((await load(code)).result, 27)
  }
})
