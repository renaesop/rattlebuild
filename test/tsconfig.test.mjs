import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {build, transform, transformSync} from '../index.mjs'

const ts = compilerOptions => ({loader:'ts',tsconfigRaw:{compilerOptions}})
const source = 'import { A as T } from "defs"; let data: T'
test('TypeScript import policy keeps side effects separately from bindings',()=>{
  for(const importsNotUsedAsValues of ['preserve','error']) {
    assert.equal(transformSync(source,ts({importsNotUsedAsValues})).code,'import "defs";\nlet data;\n')
  }
  assert.equal(transformSync(source,ts({importsNotUsedAsValues:'remove'})).code,'let data;\n')
  assert.equal(transformSync(source,ts({preserveValueImports:true})).code,'import { A as T } from "defs";\nlet data;\n')
  assert.equal(transformSync('import type {A} from "a"; import {type B} from "b";export {type X} from "c"',ts({verbatimModuleSyntax:true})).code,
    'import {} from "b";\nexport {} from "c";\n')
  assert.equal(transformSync('import { A } from "defs"',{...ts({importsNotUsedAsValues:'remove'}),loader:'js'}).code,'import { A } from "defs";\n')
})

test('tsconfigRaw accepts JSON with comments and trailing commas without altering string contents',async()=>{
  const tsconfigRaw = '{/*ok*/"compilerOptions":{"jsx":"react-jsx","jsxImportSource":"pkg//x/*a*/,}",// end\n},}'
  const {code}=await transform('<b/>',{loader:'tsx',tsconfigRaw})
  assert.match(code,/from "pkg\/\/x\/\*a\*\/,}\/jsx-runtime";/)
  const config={compilerOptions:{jsxFactory:'h',jsxFragmentFactory:'F'}}
  // Keep the unused call observable while checking the factory override.
  const settings={loader:'jsx',tsconfigRaw:config,jsxFactory:'m',minify:true}
  assert.equal(transformSync('<><b/></>',{...settings,jsxSideEffects:true}).code,'m(F,null,m("b",null));\n')
  assert.equal(transformSync('return <><b/></>',settings).code,'return m(F,null,m("b",null));\n')
  for(const raw of ['{/**','{"a":1,,}','{"a":1/*x*/2}','{,}',null,[],{compilerOptions:42}]) {
    await assert.rejects(transform('',{tsconfigRaw:raw}),/tsconfigRaw/)
  }
})

test('alwaysStrict accounts for directives, hashbangs, source maps and overrides',async()=>{
  assert.equal(transformSync('#!/usr/bin/env node\nlet n: number',ts({strict:true})).code,'#!/usr/bin/env node\n"use strict";\nlet n;\n')
  assert.equal(transformSync('"use strict";let n',ts({strict:true})).code,'"use strict";\nlet n;\n')
  assert.equal(transformSync('let n',ts({strict:true,alwaysStrict:false})).code,'let n;\n')
  assert.equal(transformSync('a()', {tsconfigRaw:{compilerOptions:{alwaysStrict:true}}}).code,'"use strict";\na();\n')
  const result=await transform('foo()', {...ts({strict:true}),sourcemap:true})
  assert.match(JSON.parse(result.map).mappings,/^;AAAA/)
  assert.throws(()=>transformSync('with (o) {}',ts({alwaysStrict:true})),/strict mode/)
  assert.equal(transformSync('x => x',ts({target:'ES5'})).code,'(x) => x;\n')
})

test('async calls isolate compiler settings and never read extends from disk',async()=>{
  const options=ts({strict:true})
  const task=transform('let n',options)
  options.tsconfigRaw.compilerOptions.strict=false
  assert.equal((await task).code,'"use strict";\nlet n;\n')
  assert.equal((await transform('let n',options)).code,'let n;\n')
  const seen=[]
  const {outputFiles:[file]}=await build({entryPoints:['a.ts'],files:{
    'a.ts':'import { T } from "./dep"; export const answer:T=42',
    'dep.ts':'tick()'
  },readFile(path){seen.push(path)},format:'cjs',tsconfigRaw:{
    extends:'./unknown.json',compilerOptions:{importsNotUsedAsValues:'preserve'}
  }})
  assert.equal(seen.some(key=>key.includes('unknown')),false)
  let calls=0
  const mod={exports:{}}
  Function('module','tick',file.text)(mod,()=>calls++)
  assert.equal(calls,1)
  assert.equal(mod.exports.answer,42)
})

test('CLI accepts inline tsconfig settings without resolving any files',()=>{
  const result=spawnSync(process.execPath,['bin/rattlebuild.mjs','--loader=ts','--tsconfig-raw={"compilerOptions":{"strict":true}}'],
    {input:'let n: number',encoding:'utf8'})
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stdout,'"use strict";\nlet n;\n')
})

test('the inserted strict directive survives folding the first statement',()=>{
  for (const input of ['if(a) b();', 'if(a) b(); else c();','if(true) b();']) {
    const {code}=transformSync(input+'return this',{...ts({alwaysStrict:true}),minify:true})
    assert.ok(code.startsWith('"use strict";'),code)
    assert.equal(Function('a','b','c',code)(true,()=>{},()=>{}),undefined)
  }
})
