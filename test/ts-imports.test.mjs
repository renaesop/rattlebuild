import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform, build } from '../index.mjs'

const ts = {loader:'ts'}
const load = text => import('data:text/javascript,' + encodeURIComponent(text))

test('type specifiers leave only live bindings and their separators', async () => {
  const src = "import unused, {type Desc, initial as n, type Data, run, type End} from 'lib'; let x: Desc = run(n);"
  assert.equal((await transform(src,ts)).code, 'import { initial as n, run } from "lib";\nlet x = run(n);\n')
  assert.equal((await transform("import root, {type Data} from 'lib'; root()",ts)).code, 'import root from "lib";\nroot();\n')
  assert.equal((await transform("import {N} from 'lib'; let x:N;",ts)).code, 'let x;\n')
  assert.equal((await transform("import {N} from 'lib'; let x;",{loader:'js'})).code, 'import { N } from "lib";\nlet x;\n')
  assert.equal((await transform("import type from from 'lib';import type from 'real';type()",ts)).code, 'import type from "real";\ntype();\n')
})

test('type and as distinguish aliases from type-only names', async () => {
  const src = "import { type as as, x, type as, type as as Rename, type 'remote key' as T } from 'lib'; x(as)"
  assert.equal((await transform(src,ts)).code, 'import { type as as, x } from "lib";\nx(as);\n')
  assert.equal((await transform("import { type as type } from 'lib'; type",ts)).code, 'import { type } from "lib";\ntype;\n')
  assert.equal((await transform("export { type x, type as as, type as as Foo, type 'n' as 'm' } from 'lib'",ts)).code,
    'export { type as as } from "lib";\n')
  assert.equal((await transform("export type * as 'a b' from 'lib'; export { type X } from 'lib'",ts)).code, '')
})

test('retain re-exported values and erase local types even when exported first', async () => {
  const src = 'export {A as Shape, b as value, C}; type A=string; const b=42; interface C {}'
  for (const minify of [false,true]) {
    const {code} = await transform(src,{...ts,minify})
    const mod = await load(code)
    assert.deepEqual(Object.keys(mod),['value'])
    assert.equal(mod.value,42)
  }
  assert.equal((await transform('type T=number; export {T}',ts)).code, 'export {};\n')
  assert.equal((await transform("export {N as value}; import {N} from 'lib'",ts)).code,
    'export { N as value };\nimport { N } from "lib";\n')
})

test('import assignments lower to declarations and prune unused aliases transitively', async () => {
  const src = "import unused = box.part; import box = shapes.data; import type T = require('defs'); let a: T;"
  assert.equal((await transform(src,ts)).code, 'let a;\n')
  const kept = 'const lib={value:42}; import root=lib; export import result=root.value;'
  const {code} = await transform(kept,ts)
  assert.equal((await load(code)).result,42)
  assert.equal((await transform("import type = require('dep'); type()",ts)).code, 'const type = require("dep");\ntype();\n')
  assert.equal((await transform("import run = require('lib')",ts)).code, 'const run = require("lib");\n')
})

test('type-only dependencies never reach virtual module resolution', async () => {
  const src = [
    'import {type T} from "./missing1";',
    'import {Shape} from "./missing2";',
    'import type C = require("./missing3");',
    'export {type D} from "./missing4";',
    'import "./effect";',
    'import {value, type A} from "./dep";',
    'export {type T, type Shape, value as result};',
    'const local: Shape = value;'
  ].join('\n')
  for (const treeShaking of [true,false]) {
    const seen = []
    const {outputFiles} = await build({
      entryPoints:['main.ts'],treeShaking,readFile(path){ seen.push(path) },
      files:{'main.ts':src,'effect.ts':'globalThis.__tsEffects=42;', 'dep.ts':'export const value=42;'}
    })
    assert.equal(seen.some(name => name.includes('missing')),false)
    try {
      const mod = await load(outputFiles[0].text + '\n//' + treeShaking)
      assert.equal(globalThis.__tsEffects,42)
      assert.equal(mod.result,42)
      assert.deepEqual(Object.keys(mod),['result'])
    } finally { delete globalThis.__tsEffects }
  }
})

test('reject malformed import and export clauses before resolving paths', async () => {
  for (const [src,message] of [
    ["import type T, {X} from 'lib'", 'Expected "from" but found ","'],
    ["import type { 'x' } from 'lib'", 'Expected "as" but found "}"'],
    ["import {type A as if} from 'lib'", 'Expected identifier but found "if"'],
    ["import {type as eval} from 'lib'", 'Cannot use "eval" as an identifier here:'],
    ["export {type 'x'}", 'Expected identifier but found "\'x\'"'],
    ["import {type A as B extra} from 'lib'", 'Expected "}" but found "extra"'],
    ["import a = fn()", 'Expected ";" but found "("'],
    ["import type x = require(foo)", 'Expected string but found "foo"'],
    ["import type", 'Expected "from" but found end of file'],
  ]) await assert.rejects(transform(src,ts), {name:'SyntaxError', message})
  const seen = []
  for (const [src,message] of [
    ["import { 'x y' as 'a' } from './dep';a()", 'Expected identifier but found "\'a\'"'],
    [String.raw`import {"\uD800" as a} from './dep';a()`, 'This import alias is invalid because it contains the unpaired Unicode surrogate U+D800'],
  ]) {
    await assert.rejects(build({entryPoints:['main.ts'],files:{'main.ts':src},
      readFile(path){ seen.push(path) }}), {name:'SyntaxError', message})
    assert.deepEqual(seen,[])
  }
})

test('a quoted import name with a space resolves to a local identifier', async () => {
  const mod={exports:{}}
  const result=await build({entryPoints:['main.ts'],format:'cjs',bundle:true,write:false,
    files:{'main.ts':"import { 'x y' as a } from './dep';export const value=a()",
      'dep.ts':"function f(){return 42} export {f as 'x y'}"}})
  Function('module',result.outputFiles[0].text)(mod)
  assert.equal(mod.exports.value,42)
})

test('source and deferred imports erase type references but keep runtime syntax', async () => {
  assert.equal((await transform("import source binary from 'asset'; let x: binary",ts)).code, 'let x;\n')
  assert.equal((await transform("import defer * as mod from 'pkg'; mod.use()",ts)).code,
    'import defer * as mod from "pkg";\nmod.use();\n')
  assert.equal((await transform("import source from 'pkg'; source()",ts)).code,
    'import source from "pkg";\nsource();\n')
})

test('module attributes have string values, support trailing commas and reject duplicate keys', async () => {
  const src = "import data from 'lib' with {type:'json',}; data"
  assert.equal((await transform(src,ts)).code, 'import data from "lib" with { type: "json" };\ndata;\n')
  assert.equal((await transform("export * from 'lib' assert { type:'json' }",ts)).code,
    'export * from "lib" assert { type: "json" };\n')
  await assert.rejects(transform("import 'lib' with {type:json}",ts),{message:'Expected string but found "json"'})
  await assert.rejects(transform("import 'lib' with {type:'json', 'type':'json'}",ts),/Duplicate import attribute/)
})

test('module exports use actual declarations and hoisted var bindings', async () => {
  const src = 'export {b, c, d, run, Box, key, hidden}; if (true) {var a=0,b=20} const {key:c}= {key:22}; let [d]=[42]; function run(){var hidden=1;return hidden} class Box {}'
  const {code} = await transform(src,ts)
  const mod = await load(code)
  assert.deepEqual(Object.keys(mod),['Box','b','c','d','run'])
  assert.equal(mod.b + mod.c,42)
  assert.equal(mod.d,42)
  assert.equal(mod.run(),1)
  assert.equal((await transform('const run=()=>{var x=2}; export {x}',ts)).code,
    'const run = () => {\n  var x = 2;\n};\nexport {};\n')
  assert.equal((await transform('export {missing}; missing()',ts)).code,'export {};\nmissing();\n')
  await assert.rejects(transform('export {missing}; missing()'),{message:'"missing" is not declared in this file'})
  await assert.rejects(transform('{ let x=1; } export {x}'),{message:'"x" is not declared in this file'})
  await assert.rejects(transform('for(let i=0;i<1;i++){} export {i}'),{message:'"i" is not declared in this file'})
})

test('attribute validation precedes implicit type elision and runtime resolution', async () => {
  const src = "import type {T} from './defs' with {'resolution-mode':'import'}; export const n:T=42;"
  const {outputFiles} = await build({entryPoints:['main.ts'],files:{'main.ts':src}})
  assert.equal((await load(outputFiles[0].text)).n,42)
  await assert.rejects(transform("import type {T} from './defs' with {type:'one', 't\\u0079pe':'two'}",ts),/Duplicate import attribute/)
  await assert.rejects(build({entryPoints:['main.ts'],files:{'main.ts':"import './x' with {type:'json'}"}}),/unsupported/)
})
