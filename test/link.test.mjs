import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build, transform } from '../index.mjs'

const load = text => import('data:text/javascript,' + encodeURIComponent(text))
async function bundle(files, options = {}) {
  return (await build({ files, entryPoints: ['main.ts'], ...options })).outputFiles[0].text
}

test('default, namespace and named imports, re-exports and directory resolution', async () => {
  const files = {
    'math/index.ts': 'export default function double(n: number) {return n * 2} export const value = 21;',
    'api.ts': 'export {default as twice} from "./math"; export * from "./math"; export * as ns from "./math";',
    'main.ts': 'import double, * as math from "./math"; import {type N, twice as f, value, ns} from "./api"; const n: N = f(value); export {n as answer}; export default [double(math.value), ns.default(ns.value), math === ns];',
  }
  for (const minify of [false, true]) {
    const result = await load(await bundle(files, {minify}))
    assert.equal(result.answer, 42)
    assert.deepEqual(result.default, [42, 42, true])
  }
})

test('default expressions, anonymous declarations and local name collisions', async () => {
  for (const value of ['function () {return 42} export const other = 1', '() => 42', 'function named(){return 42}']) {
    const text = await bundle({'main.ts': 'const __rb_default=1; export default ' + value}, {minify:true, treeShaking:false})
    assert.equal((await load(text)).default(), 42)
  }
  const text = await bundle({'main.ts':'export default class { answer: number = 42 } export const other = 1'})
  const { default: C } = await load(text)
  assert.equal(new C().answer, 42)
})

test('tree shaking follows used names across modules while retaining calls and side effects', async () => {
  const files = {
    'main.ts': 'import {used, unused} from "./api"; export const result = used();',
    'api.ts': 'export {kept as used, unused} from "./dep";',
    'dep.ts': 'const n = 21; function inner(){return n * 2} export function kept(){return inner()} export function unused(){return "DROP_ME"} const side = globalThis.__rbSide++;',
  }
  globalThis.__rbSide = 0
  try {
    const text = await bundle(files)
    assert.doesNotMatch(text, /DROP_ME/)
    assert.equal((await load(text)).result, 42)
    assert.equal(globalThis.__rbSide, 1)
    assert.match(await bundle(files, {treeShaking:false}), /DROP_ME/)
  } finally { delete globalThis.__rbSide }
})

test('standalone shaking preserves exports, direct eval, ASI and effectful initializers', async () => {
  const options = {treeShaking:true, minify:true}
  const {code} = await transform('const dead=0; function a(){return b()} function b(){return a()} const fn=(x)=>x; const keep=42; export const result=keep;', options)
  assert.equal(code, 'const keep=42;export const result=keep;\n')
  assert.equal((await load(code)).result, 42)
  assert.match((await transform('const n=42; eval("n");', options)).code, /const n/)
  for (const minify of [false,true]) {
    const {code} = await transform('const x = Math.abs(-42)\nfunction dead(){}\n[1].map(x=>x)\nexport {x}', {treeShaking:true,minify})
    assert.equal((await load(code)).x,42)
    assert.doesNotMatch(code, /dead/)
  }
})

test('missing and ambiguous exports fail before emission, explicit names override stars', async () => {
  const deps = {'a.js':'export const x=1;', 'b.js':'export const x=2;', 'c.js':'export * from "./a"; export * from "./b";'}
  await assert.rejects(bundle({...deps,'main.ts':'import {x} from "./c";'}), /Ambiguous/)
  await assert.rejects(bundle({...deps,'main.ts':'export {y} from "./c";'}), /Missing export/)
  await assert.rejects(bundle({...deps,'main.ts':'export {x, x} from "./a";'}), /Duplicate export/)
  assert.equal((await load(await bundle({...deps,'main.ts':'export * from "./c"; export {x} from "./b";'}))).x, 2)
})

test('JSX preserves expressions wrapped in comments and TSX generic arrow syntax', async () => {
  const src = 'const React={createElement:(tag,props,x)=>x}; const id=<T,>(n:T)=>n; export const result=<p>{/* note */ id(42) /* end */}{/* skip */}</p>'
  const {code} = await transform(src, {loader:'tsx', minify:true})
  assert.equal((await load(code)).result,42)
})

test('multiple entries, CommonJS and IIFE outputs have independent runtime results', async () => {
  const files = {
    'src/a.ts': 'export const n: number = 21',
    'src/b.js': 'import {n} from "./a"; export default n * 2',
  }
  const result = await build({files, entryPoints:['src/a.ts','src/b.js'], outdir:'out'})
  assert.deepEqual(result.outputFiles.map(file => file.path), ['out/a.js', 'out/b.js'])
  assert.equal((await load(result.outputFiles[1].text)).default, 42)
  const {runInNewContext} = await import('node:vm')
  for (const minify of [false,true]) {
    const opts = {files, entryPoints:['src/b.js'], minify, outfile:'out.js'}
    const cjs = await build({...opts, format:'cjs'})
    const env = {module:{}}
    runInNewContext(cjs.outputFiles[0].text, env)
    assert.equal(env.module.exports.default,42)
    const iife = await build({...opts, format:'iife', globalName:'Example'})
    assert.equal(runInNewContext(iife.outputFiles[0].text + '\nExample.default', {}), 42)
    assert.equal(iife.outputFiles[0].path,'out.js')
  }
  await assert.rejects(build({files,entryPoints:['src/a.ts'],format:'iife',globalName:'x;evil()'}), /identifier/)
  await assert.rejects(build({files,entryPoints:['src/a.ts','src/a.js']}), /duplicate output/)
})

test('shared dependency retains the union of importers and does not lose a branch with side effects',async () => {
  const files = {
    'dep.js':'export const first=20,second=22; export function dead(){return 0}',
    'a.js':'import {first} from "./dep"; export {first as x}',
    'b.js':'export {second as y} from "./dep"',
    'main.ts':'import {x} from "./a"; import {y} from "./b"; export default x+y;',
  }
  const text = await bundle(files)
  assert.equal((await load(text)).default,42)
  assert.doesNotMatch(text,/function dead/)
  const {code} = await transform('const effect = (Math.random()) ? 0 : x => x; const obj = api.value; const result=fn();', {treeShaking:true})
  assert.match(code,/Math.random/)
  assert.match(code,/api.value/)
  assert.match(code,/fn\(\)/)
})
