import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform } from '../index.mjs'

// Execute only these checked-in fixtures. Literal expectations are independent
// of the compiler and don't depend on formatting.
const cases = [
  ['export const answer = (x: number) => x * 2;', 42],
  ['export function answer(x: number) { return { n: x > 10 ? x : 0 }.n }', 21],
  ['export function answer(x: number) { return\n x + 1 }', undefined],
  ['export const answer = (x: number) => [x, 1].map(n => n + 1).join("-");', '22-2'],
  ['export function answer(x: number) { let y=1; while (y<x) y *= 2; return y }', 32],
]
test('preserves observable behavior with and without minification', async () => {
  for (const [input, expected] of cases) {
    for (const minify of [false, true]) {
      const result = await transform(input, { loader: 'ts', minify })
      const mod = await import('data:text/javascript,' + encodeURIComponent(result.code))
      assert.equal(mod.answer(21), expected)
    }
  }
})
