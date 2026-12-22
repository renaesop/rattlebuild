import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function failure(source, options) {
  let thrown
  try { transformSync(source, options) } catch (error) { thrown=error }
  assert.ok(thrown instanceof SyntaxError,source)
  assert.ok(thrown.errors?.length,source)
  return thrown.errors[0]
}

test('namespace separators require an identifier at both tag and attribute positions',()=>{
  for (const jsx of ['preserve','transform','automatic']) {
    for (const [source,ns,column] of [['<svg : 2pix/>','svg',6],['<i xml: />','xml',7],
      ['<i full-name :   />','full-name',14],['<svg:circle></svg: >','svg',18],['<α: />','α',4]]) {
      const error=failure(source,{loader:'jsx',jsx})
      assert.equal(error.text,'Expected identifier after "'+ns+':" in namespaced JSX name')
      assert.deepEqual([error.location.line,error.location.column,error.location.length],[1,column,0])
    }
  }
  const code=transformSync('<svg : rect xml : lang="de"/>',{loader:'jsx',jsx:'automatic',jsxRuntimeImports:false}).code
  assert.equal(code,'/* @__PURE__ */ jsx("svg:rect", { "xml:lang": "de" });\n')
  assert.equal(failure('<svg:rect:more/>',{loader:'jsx'}).text,'Expected ">" but found ":"')
})

test('C1 controls are neither JSX tag whitespace nor line terminators in JSX text',()=>{
  const options={loader:'jsx',jsx:'preserve'}
  assert.equal(failure('<tag\u0085x/>',options).text,'Expected ">" but found "\\u0085"')
  assert.equal(failure('<tag\u009fx/>',options).text,'Expected ">" but found "\\u009f"')
  assert.equal(transformSync('<a>\u0085</a>',options).code,'<a>\u0085</a>;\n')
  assert.equal(transformSync('<tag\u00a0x/>',options).code,'<tag x />;\n')
})

test('automatic JSX enforces strict mode only when an element needs lowering',()=>{
  for (const jsxRuntimeImports of [false,true]) {
    const options={loader:'tsx',jsx:'automatic',jsxRuntimeImports}
    const error=failure('const k=<i/>;\nwith (env) fn(<b/>)',options)
    assert.equal(error.text,'With statements cannot be used in strict mode')
    assert.deepEqual([error.location.line,error.location.column,error.location.length],[2,0,4])
    assert.equal(error.notes.length,2)
    assert.equal(error.notes[0].text,'This file is implicitly in strict mode due to the JSX element here:')
    const at=error.notes[0].location
    assert.deepEqual([at.line,at.column,at.length],[1,8,1])
    assert.equal(error.notes[1].location,null)
    assert.match(error.notes[1].text,/automatic.*import.*strict mode/)
    assert.equal(transformSync('with (env) fn(x)',options).code,'with (env) fn(x);\n')
    const explicit=failure('export {}; with (env) fn(<a/>)',options)
    assert.match(explicit.text,/ECMAScript module/)
    assert.equal(explicit.notes[0].location.column,0)
    const directive=failure('"use strict";with(env) fn(<a/>)',options)
    assert.equal(directive.text,'With statements cannot be used in strict mode')
    assert.equal(directive.notes[0].location.column,0)
    assert.equal(directive.notes[0].text,'Strict mode is triggered by the "use strict" directive here:')
  }
  assert.doesNotThrow(()=>transformSync('with (env) fn(<a/>)',{loader:'jsx',jsx:'transform'}))
})

test('invalid controls stay outside JavaScript identifiers while NBSP separates tokens',()=>{
  const error=failure('let\u0085x = 1',{})
  assert.equal(error.text,'Expected identifier but found "\\u0085"')
  assert.deepEqual([error.location.column,error.location.length],[3,2])
  assert.equal(failure('var\bx',{}).text,'Expected identifier but found "\\b"')
  assert.equal(transformSync('let\u00a0x=1').code,'let x = 1;\n')
  assert.equal(transformSync('const s="\u0085"',{charset:'utf8'}).code,'const s = "\u0085";\n')
  assert.throws(()=>transformSync('object.var\u0085x'),SyntaxError)
})
