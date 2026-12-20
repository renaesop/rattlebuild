import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform } from '../index.mjs'
import * as reference from 'esbuild-wasm'

// Execute only these checked-in fixtures. Literal expectations are independent
// of both compilers. Printer and renaming differences are intentional.
const cases = [
  ['export const answer = (x: number) => x * 2;', 42],
  ['export function answer(x: number) { return { n: x > 10 ? x : 0 }.n }', 21],
  ['export function answer(x: number) { return\n x + 1 }', undefined],
  ['export const answer = (x: number) => [x, 1].map(n => n + 1).join("-");', '22-2'],
  ['export function answer(x: number) { let y=1; while (y<x) y *= 2; return y }', 32],
]
test('agrees with esbuild-wasm on observable results', async t => {
  t.after(() => reference.stop())
  for (const [input, expected] of cases) {
    for (const compiler of [transform, reference.transform]) {
      const result = await compiler(input, { loader: 'ts', minify: true })
      const mod = await import('data:text/javascript,' + encodeURIComponent(result.code))
      assert.equal(mod.answer(21), expected)
    }
  }
})
