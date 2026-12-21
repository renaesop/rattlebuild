import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const emit=(s,o={})=>transformSync(s,{format:'esm',...o}).code
const url=s=>'data:text/javascript,'+encodeURIComponent(s)
const load=s=>import(url(s))

test('explicit ESM output moves named re-exports into the local export list',()=>{
  assert.equal(emit('export {exists} from "fs"'),'import { exists } from "fs";\nexport {\n  exists\n};\n')
  assert.equal(emit('export * as fs from "fs"'),'import * as fs from "fs";\nexport {\n  fs\n};\n')
  assert.equal(emit('export {default as X,foo,bar as baz} from "pkg"'),
    'import { default as default2, foo, bar } from "pkg";\nexport {\n  default2 as X,\n  bar as baz,\n  foo\n};\n')
  assert.equal(emit('export * from "pkg"'),'export * from "pkg";\n')
})

test('empty local exports are elided only when explicitly converting to ESM',()=>{
  assert.equal(emit('export {}'),'')
  assert.equal(emit('console.log(1);export {}'),'console.log(1);\n')
  assert.equal(emit('export {} from "pkg"'),'import {} from "pkg";\n')
  assert.equal(transformSync('export {}').code,'export {};\n')
  assert.equal(emit('export {};console.log("export {}")'),'console.log("export {}");\n')
})

test('re-export aliases cannot shadow globals or local references',async()=>{
  assert.equal(emit('export {foo as b} from "dep";foo()'),
    'import { foo as foo2 } from "dep";\nfoo();\nexport {\n  foo2 as b\n};\n')
  const mod=url('export let count=2;export function tick(){count++}')
  for(const minifyWhitespace of [false,true]){
    const code=emit('export {count as "num items",tick} from "'+mod+'"; const count=12; export {count}',{minifyWhitespace})
    const ns=await load(code)
    const before=ns['num items']
    ns.tick()
    assert.equal(ns['num items'],before+1)
    assert.equal(ns.count,12)
  }
})

test('named declarations stay live, separate from nested declarations and string literals',async()=>{
  const src='export let current=1; export function update(){current++;return "export {}"}; export {current as alias}'
  const js=emit(src)
  assert.match(js,/export \{\n  current as alias,\n  current,\n  update\n\};\n$/)
  const api=await load(js)
  assert.deepEqual([api.alias,api.update(),api.alias,api.current],[1,'export {}',2,2])
  assert.throws(()=>emit('export { as } from'),SyntaxError)
})
