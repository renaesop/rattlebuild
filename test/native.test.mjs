import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform, build } from '../index.mjs'

const evaluate = code => import('data:text/javascript,' + encodeURIComponent(code))

for (const [name, input, expected] of [
  ['templates and nested expressions', 'const id: number = 21; export const result = `hello ${`n=${id * 2}`}`;', 'hello n=42'],
  ['regex and division', 'export const result = /[/]ok\\d+/i.test("/ok9") ? 84 / 2 : 0;', 42],
  ['classes and fields', 'class A { readonly n: number = 21; twice(): number {return this.n * 2} } export const result = new A().twice();', 42],
  ['type parameters', 'interface Box<T> { value: T } function read<T>(box: Box<T>): T { return box.value } export const result = read<number>({value:42});', 42],
  ['destructuring', 'const {a, b: [b]} = {a: 20, b: [22]}; export const result = a + b;', 42],
  ['loops and control flow', 'let count = 0; for (const x of [20, -1, 22]) { if (x < 0) continue; count += x; } export const result = count;', 42],
  ['catch and switch', 'let n: number; try { throw 1; } catch(e) { switch(e) {case 1:n=42;break;default:n=0;} } export const result=n;', 42],
  ['type-only specifiers', 'type Pair = [number, number]; const xs = [20,22] satisfies Pair; export const result = xs[0]! + xs[1]!;', 42],
  ['async arrows', 'const f = async (n: number): Promise<number> => n * 2; export const result = await f(21);', 42],
]) test(name, async () => {
  for (const minify of [true, false]) {
    const {code} = await transform(input, {loader:'ts', minify})
    assert.equal((await evaluate(code)).result, expected)
  }
})

test('TSX lowers components, fragments, props, JS expressions and entities', async () => {
  const source = `
    const React = { Fragment: "fragment", createElement: (...args) => args };
    const Title = "title";
    const render = (n: number) => <><Title flag count={n}/><div data-x="&quot;">Hello &amp; {n * 2}</div></>;
    export const result = render(21);
  `
  for (const minify of [true, false]) {
    const {code} = await transform(source, {loader:'tsx', minify})
    assert.deepEqual((await evaluate(code)).result, ['fragment', null,
      ['title', {flag:true, count:21}], ['div', {'data-x':'"'}, 'Hello & ', 42]])
  }
})

test('JSX never rewrites a tag inside a string, and checks closing tags', async () => {
  const {code} = await transform('const s = "<x />"; export const view = <span>{s}</span>', {loader:'jsx'})
  assert.match(code, /React\.createElement/)
  assert.match(code, /"<x \/>"/)
  await assert.rejects(transform('const x = <p></div>', {loader:'jsx'}), {name:'SyntaxError',message:'Unexpected closing "div" tag does not match opening "p" tag'})
})
