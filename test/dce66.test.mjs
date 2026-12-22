import assert from 'node:assert/strict'
import {test} from 'node:test'
import {transformSync} from '../index.mjs'

const code = (source, options = {}) => transformSync(source, {minifySyntax: true, ...options}).code

test('no-side-effects declarations drop unused calls but retain argument order and used values', () => {
  for (const declaration of [
    '/* #__NO_SIDE_EFFECTS__ */ function f(v) { record("call"); return v }',
    '// @__NO_SIDE_EFFECTS__\nconst f = v => { record("call"); return v }',
    'const f = /* @__NO_SIDE_EFFECTS__ */ function(v) { record("call"); return v }',
  ]) {
    const source = declaration + '; f(record(1), record(2)); record(f(3))'
    for (const ignoreAnnotations of [false, true]) {
      const result = code(source, {ignoreAnnotations})
      const log = []
      Function('record', result)(x => { log.push(x) })
      assert.deepEqual(log, ignoreAnnotations ? [1, 2, 'call', 'call', 3] : [1, 2, 'call', 3])
      if (ignoreAnnotations) assert.doesNotMatch(result, /__NO_SIDE_EFFECTS__|__PURE__/)
      else assert.match(result, /record\(\/\* @__PURE__ \*\/ f\(3\)\)/)
    }
  }
})

test('no-side-effects respects shadowing, assignment, initialization and marker boundaries', () => {
  const decl = '/* @__NO_SIDE_EFFECTS__ */ function f() {}'
  for (const source of [decl + '; function run(f){f(1)} run(record)', decl + '; f=record; f(1)',
    '/* @__NO_SIDE_EFFECTS__more */ function f(){record(1)} f()']) {
    const events = []
    Function('record', code(source))(x => events.push(x))
    assert.deepEqual(events, [1])
  }
  assert.throws(Function(code('f(); /* @__NO_SIDE_EFFECTS__ */ const f=()=>{}')), ReferenceError)
})

test('discarded tagged templates evaluate substitutions without string coercion', () => {
  const source = '// @__NO_SIDE_EFFECTS__\nfunction tag(){record("tag")} tag`foo${a}${b}`;'
  assert.equal(code(source), '// @__NO_SIDE_EFFECTS__\nfunction tag() {\n  record("tag");\n}\na, b;\n')
  assert.throws(Function('record', 'a', code(source)).bind(null, () => {}, Symbol()), ReferenceError)
  const trace = []
  Function('record', 'a', 'b', code(source))(x => trace.push(x), Symbol(), 0)
  assert.deepEqual(trace, [])
  Function('record', 'a', 'b', code(source, {ignoreAnnotations: true}))(x => trace.push(x), Symbol(), 0)
  assert.deepEqual(trace, ['tag'])
})

test('unused spread calls still iterate arguments including abrupt completion', () => {
  const source = '/* @__PURE__ */ fn(...items); /* @__PURE__ */ new Fn(...items);'
  assert.equal(code(source), '[...items];\n[...items];\n')
  const events = []
  const items = {*[Symbol.iterator]() { events.push('iterate'); yield 1 }}
  Function('items', code(source))(items)
  assert.deepEqual(events, ['iterate', 'iterate'])
  assert.throws(() => Function('items', code(source))(null), TypeError)
})

test('an annotated factory does not annotate a call on its return value', () => {
  const source = '/* @__NO_SIDE_EFFECTS__ */ function factory(){return obj} factory().run()'
  const result = code(source)
  assert.doesNotMatch(result, /__PURE__/)
  let count = 0
  Function('obj', result)({run() { count++ }})
  assert.equal(count, 1)
})

test('namespace lowering retains annotations and preserves an empty loop body', () => {
  const input = 'namespace N { /* @__NO_SIDE_EFFECTS__ */ export function f(){} while(false); }'
  assert.match(code(input, {loader: 'ts', minifySyntax: false}), /\/\/ @__NO_SIDE_EFFECTS__\n  function f/)
  const compact = code(input, {loader: 'ts', minifySyntax: false, minifyWhitespace: true})
  assert.match(compact, /while\(false\);/)
  Function(compact)()
})
