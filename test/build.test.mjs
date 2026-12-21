import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from '../index.mjs'

const bundle = (files, minify = true) => build({ files, minify, entryPoints: ['main.ts'] })
const load = text => import('data:text/javascript,' + encodeURIComponent(text))

test('links virtual TS and JS, aliases and repeated dependencies', async () => {
  const files = {
    'lib/value.ts': 'export const base: number = 20, step = 2;',
    'lib/add.js': 'import {step} from "./value.ts"; export function add(x) {return x + step}',
    'main.ts': 'import {base} from "./lib/value.ts"; import {add as plus} from "./lib/add.js"; export const answer = plus(base * 2);',
    'unused.ts': 'this is deliberately invalid',
  }
  for (const minify of [true, false]) {
    const { outputFiles: [out] } = await bundle(files, minify)
    assert.equal((await load(out.text)).answer, 42)
    assert.equal(out.text.match(/const base/g).length, 1)
    assert.equal(out.path, 'bundle.js')
    assert.equal(new TextDecoder().decode(out.contents), out.text)
  }
})

test('side effects run once and erased imports need no files', async () => {
  const files = {
    'effect.js': 'globalThis.__rbTest += 1;',
    'main.ts': 'import type {N} from "./types.ts"; import "./effect.js"; import "./effect.js"; export const n: N = globalThis.__rbTest;',
  }
  globalThis.__rbTest = 0
  try {
    const result = await bundle(files)
    assert.equal((await load(result.outputFiles[0].text)).n, 1)
  } finally { delete globalThis.__rbTest }
})

test('rejects unresolved, cyclic or unsupported module graphs', async () => {
  for (const [source, reason] of [
    ['import "./missing.js";', /Missing module/],
    ['import "./main.ts";', /Circular/],
    ['import "../out.js";', /escapes/],
    ['import "pkg";', /relative/],
    ['import {x} from "./empty.js";', /Missing export/],
    ['export let x=;', SyntaxError],
    ['export default 42; export default 7;', /Duplicate export/],
    ['import("./dynamic.js");', SyntaxError],
  ]) await assert.rejects(bundle({ 'main.ts': source, 'empty.js': '' }), reason)
  await assert.rejects(build({entryPoints: [], files: {}}), /one virtual/)
})

test('top-level let and var exports retain live values in CommonJS',async()=>{
  const {outputFiles:[file]}=await build({stdin:{contents:'export let x=1; export var y=2; export function inc(){x++;y++}'},bundle:true,format:'cjs'})
  const module={exports:{}}
  Function('module',file.text)(module)
  assert.equal(module.exports.x,1)
  module.exports.inc()
  assert.deepEqual([module.exports.x,module.exports.y],[2,3])
})
