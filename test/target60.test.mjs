import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const emit=(src,options={})=>transformSync(src,{target:'es2019',...options}).code
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('older targets use a namespace import followed by a live local export',async()=>{
  const src='export * as os from "node:os"'
  const want='import * as os from "node:os";\nexport { os };\n'
  for(const target of ['es2019','chrome71','firefox79','node13.1','safari14','ios14.4','edge78']) {
    assert.equal(emit(src,{target}),want)
  }
  for(const target of ['es2020','chrome72','firefox80','node13.2','safari14.1','ios14.5','edge79']) {
    assert.equal(emit(src,{target}),src+';\n')
  }
  assert.equal(emit(src,{supported:{'export-star-as':true}}),src+';\n')
  assert.equal(emit(src,{target:'esnext',supported:{'export-star-as':false}}),want)
  assert.equal((await load(emit(src))).os,await import('node:os'))
  assert.throws(()=>emit('export * as os from 1'),SyntaxError)
})

test('namespace aliases avoid collision with exported locals and preserve the request order',async()=>{
  const src='export * as ns from "node:os";let ns=123;export {ns as value}'
  const code=emit(src)
  assert.equal(code,'import * as ns from "node:os";\nexport { ns };\nlet ns2 = 123;\nexport { ns2 as value };\n')
  for(const minifyWhitespace of [true,false]) {
    const actual=emit(src+';export * as default from "node:path"',{minifyWhitespace})
    assert.doesNotMatch(actual,/export\s*\*/)
    assert.ok(actual.indexOf('node:os')<actual.indexOf('node:path'))
    const result=await load(actual)
    assert.equal(result.value,123)
    assert.equal(result.ns,await import('node:os'))
    assert.equal(result.default,await import('node:path'))
  }
})

test('namespace lowering avoids captures of free references and shadowed locals',async()=>{
  const code=emit('export * as Math from "node:path";export const abs=Math.abs(-2);export function read(Math){return Math}')
  assert.doesNotMatch(code,/export\s*\*/)
  const api=await load(code)
  assert.equal(api.Math,await import('node:path'))
  assert.equal(api.abs,2)
  assert.equal(api.read(42),42)
  const keep='// not syntax\n"export * as ns from path";export * from "node:os"'
  assert.doesNotMatch(emit(keep),/import\s*\*/)
})

test('optional catch lowering allocates the first free numbered binding',()=>{
  assert.equal(emit('try{}catch{var e,e2}var e3',{target:'es2018'}),
    'try {\n} catch (e4) {\n  var e, e2;\n}\nvar e3;\n')
  for(const minifyWhitespace of [false,true]) {
    const code=emit('let e=2,e3=40;try{throw 0}catch{let \\u00652=1;return e+e3+e2}',{target:'es2018',minifyWhitespace})
    assert.equal(Function(code)(),43)
  }
})

test('ASCII namespace lowering preserves escaped names and leaves unrelated clauses alone',()=>{
  assert.equal(emit('export * as π from "lib"',{target:'es5',charset:'ascii'}),
    'import * as \\u03C0 from "lib";\nexport { \\u03C0 };\n')
  assert.equal(emit('export {π as p} from "lib"',{target:'es5',charset:'ascii'}),
    'export { \\u03C0 as p } from "lib";\n')
  assert.equal(emit('export * as mod from "info" with {type:"json"}',{supported:{'import-attributes':true}}),
    'import * as mod from "info" with { type: "json" };\nexport { mod };\n')
})
