import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform, build} from '../index.mjs'
import {checkBudget} from '../scripts/budget.mjs'

const load = code => import('data:text/javascript,' + encodeURIComponent(code))

test('decimal gzip budget rejects equality, oversize and missing measurements', () => {
  assert.doesNotThrow(() => checkBudget({wasmGzip:198000,withJSGzip:199999}))
  assert.throws(() => checkBudget({wasmGzip:199999,withJSGzip:200000}), /Wasm \+ JS/)
  assert.throws(() => checkBudget({wasmGzip:200000,withJSGzip:200001}), /Wasm must/)
  assert.throws(() => checkBudget({wasmGzip:1,withJSGzip:204799}), /Wasm \+ JS/)
  assert.throws(() => checkBudget({}), /Wasm must/)
})

test('JSON loader accepts valid JSON with escapes and handles __proto__ as data', async () => {
  const {code} = await transform('{"__proto__":{"x":true}, "items":[1.5e1,-0,null,false,"\\u0034\\n"],"items2":42}', {loader:'json',format:'esm',minify:true})
  const obj = (await load(code)).default
  assert.equal(Object.getPrototypeOf(obj), Object.prototype)
  assert.equal(Object.hasOwn(obj, '__proto__'),true)
  assert.deepEqual(obj.__proto__, {x:true})
  assert.equal(obj.x,undefined)
  assert.deepEqual(obj.items,[15,-0,null,false,"4\n"])
  assert.equal(obj.items2,42)
})

test('JSON loader rejects JavaScript syntax, trailing tokens and malformed data',async () => {
  for (const src of ['{"a":1,}', '[,]', '{"x":alert(0)}', '{bare:1}', '"\\u0xx0"', '"\\x42"', '01', '1.', '0e+', 'null true', '"a\nb"', '//x\n[]', '[1,]', '']) {
    await assert.rejects(transform(src, {loader:'json'}), SyntaxError,src)
  }
})

test('text loader quotes literal content, JSON and text can be bundled',async () => {
  const message = '你好 👋\r\n"\\\t\u0000\u2028\u2029'
  const result = await transform(message,{loader:'text',format:'esm'})
  assert.equal((await load(result.code)).default,message)
  const {outputFiles} = await build({files:{
    'main.ts': 'import msg from "./hello.txt"; import data from "./data.json"; export default [msg, data.n];',
    'hello.txt':message, 'data.json':'{"n":42}',
  },entryPoints:['main.ts']})
  assert.deepEqual((await load(outputFiles[0].text)).default,[message,42])
})

test('CSS keeps strings, descendant selectors, math spaces and escaped characters',async () => {
  const source = '/* head */ .a :hover, .a .b { color: red; width: calc(100% - 2px); content: "/* x */"; }'
  assert.equal((await transform(source,{loader:'css',preserveFormatting:true})).code, source)
  assert.equal((await transform(source,{loader:'css',minify:true})).code,
    '.a :hover,.a .b{color:red;width:calc(100% - 2px);content:"/* x */"}\n')
  const recovered=await transform('a{',{loader:'css'})
  assert.equal(recovered.code,'a {\n}\n')
  assert.equal(recovered.warnings[0].text,'Expected "}" to go with "{"')
  const stray=await transform('}',{loader:'css'})
  assert.equal(stray.code,'} {\n}\n')
  assert.deepEqual(stray.warnings.map(w=>[w.text,w.location.column]),[['Unexpected "}"',0]])
  const string=await transform('b{content:"x}',{loader:'css'})
  assert.equal(string.code,'b {\n  content: "x}\n  ;\n}\n')
  assert.deepEqual(string.warnings.map(w=>[w.text,w.location.column]),[
    ['Expected "}" to go with "{"',13],['Unterminated string token',13],
  ])
  assert.equal(string.warnings[0].notes[0].location.column,1)
  const fn=await transform('a{width:calc(1px}',{loader:'css'})
  assert.equal(fn.code,'a {\n  width: calc(1px});\n}\n')
  assert.deepEqual(fn.warnings.map(w=>[w.text,w.location.column]),[['Expected ")" to go with "("',17]])
  assert.equal(fn.warnings[0].notes[0].location.column,12)
  await assert.rejects(transform('/*',{loader:'css'}),SyntaxError)
})

test('CSS entry and side-effect imports emit separate style output in dependency order', async () => {
  const files = {
    'base.css':'.base { padding: 0; }',
    'ui.js':'import "./base.css"; import "./ui.css";',
    'ui.css':'.ui { color: teal; }',
    'main.ts':'import "./ui.js"; import "./base.css"; export default 42;',
  }
  const {outputFiles} = await build({files, entryPoints:['main.ts'],minify:true,outfile:'app.js'})
  assert.deepEqual(outputFiles.map(f=>f.path),['app.js','app.css'])
  assert.equal(outputFiles[1].text,'.base{padding:0}.ui{color:teal}')
  assert.equal((await load(outputFiles[0].text)).default,42)
  const only = await build({files,entryPoints:['ui.css'],minify:true})
  assert.equal(only.outputFiles[0].path,'bundle.css')
  assert.equal(only.outputFiles[0].text,'.ui{color:teal}')
  await assert.rejects(build({files:{...files,'main.ts':'import data from "./base.css";'},entryPoints:['main.ts']}),/CSS/)
})
