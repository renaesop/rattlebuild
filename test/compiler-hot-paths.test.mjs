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

const typed = (entry, files = {}, options = {}) => buildSync({
  entryPoints: ['entry.ts'], bundle: true, format: 'esm', write: false,
  target: 'es2019', jsxFactory: 'view',
  files: {
    'entry.ts': entry,
    'view.ts': 'export function view(tag:string, props:any, n:number){return props.weight*n}',
    'card.tsx': `import { view } from "./view"
      type Props = {item?: {qty: number}}
      const weight = 4
      export function Card(props: Props) {
        return <span weight={weight}>{props.item?.qty ?? 3}</span>
      }
      export const spare = 17`,
    ...files,
  },
  ...options,
}).outputFiles[0].text

test('a typed dependency can gain a second importer without keeping stale roots', async () => {
  const first = 'import {Card} from "./card"; export const result=Card({})'
  const code = typed(first)
  assert.doesNotMatch(code, /\bspare\b|\?\.|\?\?/)
  assert.equal((await load(code)).result, 12)
  const more = typed('import {Card} from "./card"; import {other} from "./other"; export const result=Card({})+other', {
    'other.ts': 'import {spare} from "./card"; export const other=spare',
  })
  assert.equal((await load(more)).result, 29)
  assert.equal(typed(first), code)
  const ns = typed('import * as m from "./card"; export const result=m.Card({item:{qty:2}})+m.spare')
  assert.equal((await load(ns)).result, 25)
  const full = typed(first, {}, {treeShaking: false})
  assert.match(full, /\bspare\b/)
  assert.equal((await load(full)).result, 12)
})

test('the typed linker preserves live reads, aliased imports, shadows and side effects', async () => {
  const files = {
    'data.ts': 'export let n=1; export function tick(){return ++n}',
    'read.ts': `import {n as value, tick} from "./data"
      tick()
      export function read() {
        function local(value: number){return value + 1}
        return [value, tick(), local(5), value]
      }`,
  }
  const code = typed('import {read as test} from "./read"; export const result=test()', files)
  assert.deepEqual((await load(code)).result, [2,3,6,3])
  const cycle = typed('import {left} from "./left"; export const result=left(3)', {
    'left.ts': 'import {right} from "./right"; export function left(n:number){return n?right(n-1):11}',
    'right.ts': 'import {left} from "./left"; export function right(n:number){return n?left(n-1):12}',
  })
  assert.equal((await load(cycle)).result, 12)
})

test('typed imports keep diagnostics, input limits and top-level var hoisting', async () => {
  const entry = 'import {read} from "./read"; export const result=read()'
  const output = typed(entry, {
    'read.ts': 'if (true) { var n = 4 } export function read(){var other = 3; return n + other}',
  })
  assert.equal((await load(output)).result, 7)
  assert.throws(() => typed(entry, {'read.ts':'export function read(){}; export const unused = )'}), /Unexpected/)
  assert.throws(() => typed(entry, {'read.ts':'export function read(){}' + ' '.repeat(256*1024)}), /256 KiB/)
  const long = typed(entry, {'read.ts':'export function read(){return 9}' + ' '.repeat(17000)})
  assert.equal((await load(long)).result, 9)
})
