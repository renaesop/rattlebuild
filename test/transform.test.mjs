import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform } from '../index.mjs'

const compact = { charset: 'utf8', loader: 'ts', minifyWhitespace: true }
const cases = [
  ['type annotations', 'const count: number = 40 + 2;', 'const count=40+2;'],
  ['aliases and interfaces', 'type ID = string | number; interface User { id: ID; nick?: string }\nexport function id(u: User): ID { return u.id }', 'export function id(u){return u.id}'],
  ['typed arrows', 'const f = (n: number, step: number = 1): number => n + step;', 'const f=(n,step=1)=>n+step;'],
  ['arrays and optional chaining', 'const xs: Array<number> = [1,2]; xs?.map((x: number) => x**2) ?? [];', 'const xs=[1,2];xs?.map((x)=>x**2)??[];'],
  ['colon contexts', 'const p: {x: number} = { x: a ? b : c };', 'const p={x:a?b:c};'],
  ['string contents', String.raw`const url: string = "https://a.test//x/*y*/\""; // remove`, "const url='https://a.test//x/*y*/\"';"],
  ['type-only imports', 'import type { Item } from "./types"; export const x: Item = data as Item;', 'export const x=data;'],
  ['operator boundaries', 'a + +b; c - -d; ++a + ++b; 1 .toString();', 'a+ +b;c- -d;++a+ ++b;1 .toString();'],
  ['automatic semicolons', 'let n = 1\n++n\nn++\nn', 'let n=1;++n;n++;n;'],
  ['restricted return', 'function f(){ return /*\n*/ 42 }', 'function f(){return;42}', [{
    id: 'semicolon-after-return', pluginName: '',
    text: 'The following expression is not returned because of an automatically-inserted semicolon',
    location: { file: '<stdin>', namespace: 'file', line: 1, column: 20, length: 0,
      lineText: 'function f(){ return /*', suggestion: '' },
    notes: [], detail: undefined,
  }]],
  ['if and else', 'if (b) ok()\nelse fail()', 'if(b)ok();else fail();'],
  ['loop', 'let a = 0; for(let i: number=0;i<8;i++) { a+=i }', 'let a=0;for(let i=0;i<8;i++){a+=i}'],
  ['non-ASCII data', 'const x: string = "你好 👋";', 'const x="你好 👋";'],
  ['nothing', '', ''],
]
for (const [name, source, expected, warnings = []] of cases) {
  test(name, async () => {
    assert.deepEqual(await transform(source, compact), { code: expected ? expected + '\n' : '', warnings })
  })
}

test('preserveFormatting keeps comments and spacing', async () => {
  const source = ' // keep\nconst n = 42; /* why */\n'
  assert.equal((await transform(source, {preserveFormatting:true})).code, source)
  assert.equal((await transform('const n: number = 42;', { loader: 'ts' })).code, 'const n = 42;\n')
})

test('unsupported syntax never returns partial output', async () => {
  for (const source of ['const a = 1; const b = ', 'const s = "open', '/*', 'function f(){', 'const n = /unterminated;', 'throw\nerr', 'enum Color { Red Green }', 'const x = <p/>']) {
    await assert.rejects(transform(source, compact), SyntaxError, source)
  }
  await assert.rejects(transform('enum Color { Red }'), SyntaxError)
  await assert.rejects(transform('const a: number = 1;'), SyntaxError)
  await assert.rejects(transform('let a = 1;', { target: 'es5' }), /Transforming let to the configured target environment is not supported yet/)
  await assert.rejects(transform('', { loader: 'unknown' }), /loader/)
  await assert.rejects(transform('('.repeat(100) + '0' + ')'.repeat(100)), /Nesting/)
})

test('calls share no input, failed output or partial UTF-8', async () => {
  const big = 'const text: string = "' + '🦀'.repeat(20000) + '";'
  const results = await Promise.allSettled([transform(big, compact), transform('let ='), transform('42;')])
  assert.equal(results[0].value.code, 'const text="' + '🦀'.repeat(20000) + '";\n')
  assert.equal(results[1].status, 'rejected')
  assert.equal(results[2].value.code, '42;\n')
  await assert.rejects(transform('🦀'.repeat(65537)), /256 KiB/)
})
