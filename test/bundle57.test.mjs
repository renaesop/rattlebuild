import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const build=(source,extra={},others={})=>buildSync({files:{'entry.js':source,...others},
  entryPoints:['entry.js'],write:false,bundle:true,format:'iife',...extra}).outputFiles[0].text

test('program directives precede legal comments, including comments between directives',()=>{
  const source='//! first\n"use client"\n//! second\n"one;two"\nx()'
  const output='"use client";\n"one;two";\n//! first\n//! second\nx();\n'
  assert.equal(transformSync(source).code,output)
  assert.equal(transformSync(source,{minifySyntax:true}).code,output)
  assert.equal(transformSync('//! note\n"tag".toUpperCase(); "use strict"; return this').code,
    '//! note\n"tag".toUpperCase();\n"use strict";\nreturn this;\n')
})

test('a converted script keeps hashbang and directives outside its IIFE',()=>{
  const source='#!/usr/bin/env node\n//! notice\n"use client"; "extra"; send(7)'
  const text=transformSync(source,{format:'iife',minifySyntax:true}).code
  assert.equal(text,'#!/usr/bin/env node\n"use client";\n"extra";\n(() => {\n  //! notice\n  send(7);\n})();\n')
  let result
  Function('send',text.slice(text.indexOf('\n')))(v=>result=v)
  assert.equal(result,7)
})

test('bundling keeps entry directives and drops dependency directives without moving notices across modules',()=>{
  const entry='//! one\n"use client"; //! two\n"next"; import "./dep"; entry()'
  const other={'dep.js':'//! inner\n"use server"; dep()'}
  const text=build(entry,{minifySyntax:true,legalComments:'inline'},other)
  assert.equal(build(entry,{minifySyntax:true},other),
    '"use client";\n"next";\n(() => {\n  // dep.js\n  dep();\n\n  // entry.js\n  entry();\n})();\n//! inner\n//! one\n//! two\n')
  assert.equal(text,'"use client";\n"next";\n(() => {\n  // dep.js\n  //! inner\n  dep();\n\n  // entry.js\n  //! one\n  //! two\n  entry();\n})();\n')
  const order=[]
  Function('entry','dep',text)(()=>order.push('entry'),()=>order.push('dep'))
  assert.deepEqual(order,['dep','entry'])
})

test('CommonJS script entry directives precede the file banner',()=>{
  for(const [source,extra] of [['"use strict";send(1)',{}],['send(1)',{tsconfigRaw:{compilerOptions:{alwaysStrict:true}}}]]) {
    assert.equal(build(source,{format:'cjs',...extra}),'"use strict";\n\n// entry.js\nsend(1);\n')
  }
})

test('entry directives retain their spelling and cannot change strictness during conversion',()=>{
  for(const minifyWhitespace of [false,true]){
    const settings={format:'iife',minifyWhitespace}
    for(const source of ['"use str\\x69ct";report((function(){return this})())',
      '"text".toUpperCase();"use strict";report((function(){return this})())',
      '"x";"use strict";report((function(){return this})())']){
      for(const text of [transformSync(source,settings).code,build(source,settings)]){
        let result
        Function('report',text)(v=>result=v)
        assert.equal(result,source.startsWith('"x"')?undefined:globalThis)
      }
    }
  }
})

test('JS syntax minification drops unused bindings while retaining module requests',async()=>{
  const settings={minifySyntax:true}
  const source='import later from "one";import * as ns from "two";import {unused} from "three";'
  assert.equal(transformSync(source,settings).code,'import "one";\nimport "two";\nimport "three";\n')
  assert.equal(transformSync('import d,{a,b} from "deps";show(d)',settings).code,'import d from "deps";\nshow(d);\n')
  assert.equal(transformSync('import d,{a,b as c} from "deps";show(c)',settings).code,'import { b as c } from "deps";\nshow(c);\n')
  assert.equal(transformSync('import gone from "data" with {type:"json"}',settings).code,'import "data" with { type: "json" };\n')
  const error=transformSync('import {unused} from "data:text/javascript,export%20const%20unused%3D0%3Bthrow%20new%20Error(%22loaded%22)"',settings).code
  await assert.rejects(import('data:text/javascript,'+encodeURIComponent(error)),{message:'loaded'})
})

test('minification retains import references in exports, eval and shorthand properties',async()=>{
  const compile=source=>transformSync(source,{minifySyntax:true}).code
  assert.equal(compile('import x from "dep"; export {x}'),'import x from "dep";\nexport { x };\n')
  assert.equal(compile('import * as ns from "dep";log({ns})'),'import * as ns from "dep";\nlog({ ns });\n')
  assert.equal(compile('import x from "dep";eval("x")'),'import x from "dep";\neval("x");\n')
  const code=compile('import {a as x, b} from "data:text/javascript,export%20const%20a%3D7%2Cb%3D9"; export const answer={x}')
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(code))).answer,{x:7})
})

test('a global name receives the wrapped exports after the directive prologue',()=>{
  for(const minifyWhitespace of [false,true]){
    const code=transformSync('"use client";"feature";export const value=7',{format:'iife',globalName:'example',minifyWhitespace}).code
    const api=Function(code+'\nreturn example')()
    assert.equal(api.value,7)
    assert.ok(code.startsWith(minifyWhitespace?'"use client";"feature";var example=':'"use client";\n"feature";\nvar example = '))
  }
})

test('minification preserves side effects, evaluation phases, shadowing and TypeScript erasure',async()=>{
  const opts={minifySyntax:true}
  assert.equal(transformSync('import "one"; import {} from "two"',opts).code,'import "one";\nimport "two";\n')
  assert.equal(transformSync('import defer * as ns from "later"; import source unit from "binary"',opts).code,
    'import defer * as ns from "later";\nimport source unit from "binary";\n')
  assert.equal(transformSync('import {Type} from "types";let x:Type',{loader:'ts',...opts}).code,'let x;\n')
  const input='import {x as y} from "data:text/javascript,export%20const%20x%3D7";function local(y){return y}export const pair=[local(3),y]'
  const text=transformSync(input,opts).code
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(text))).pair,[3,7])
})

test('erased leading declarations cannot create a blank line before the first emitted statement',()=>{
  const src='declare const f = () => {}\nshow(1)'
  assert.equal(transformSync(src,{loader:'ts'}).code,'show(1);\n')
  assert.equal(transformSync('//! notice\n'+src,{loader:'ts'}).code,'//! notice\nshow(1);\n')
  assert.equal(transformSync('first()\n'+src,{loader:'ts'}).code,'first();\nshow(1);\n')
})
