import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { transformSync } from '../index.mjs'

const print = (source, minifySyntax = true, minifyWhitespace = false) =>
  transformSync(source, {minifySyntax, minifyWhitespace}).code
function check(source, expected) {
  for (const compact of [false, true]) {
    const code = print(source, true, compact)
    assert.deepEqual(Function(code)(), expected, code)
  }
}

test('empty anonymous calls have no effects when both parameter and argument lists are empty', () => {
  assert.equal(print('var result = (() => {})()'), 'var result = void 0;\n')
  assert.equal(print('var result = (() => {})()', false), 'var result = /* @__PURE__ */ (() => {\n})();\n')
  assert.equal(print('var result = (function() {})()'), 'var result = /* @__PURE__ */ (function() {\n})();\n')
  for (const f of ['function(){}', 'function*(){}', 'async function(){}', 'async ()=>{}']) {
    assert.equal(print('(' + f + ')()'), '')
  }
  check('const a=(()=>{})(); const b=new (function(){})(); return [a,typeof b]', [undefined, 'object'])
  assert.throws(Function(print('new (()=>{})()')), TypeError)
  assert.throws(Function(print('(()=>{})().x')), TypeError)
  assert.throws(() => print('(function(){})('), SyntaxError)
})

test('calls evaluate arguments before initializers and propagate abrupt completion', () => {
  check('let n=0; (function(a,b=++n){})(n++); (({x})=>{})({get x(){n++}}); return n', 3)
  check('let n=0; (function(){})(n++,n++); (()=>{})(...{*[Symbol.iterator](){n++;yield 2}}); return n', 3)
  const spread = 'let hits=0;Array.prototype[Symbol.iterator]=function*(){hits++};(()=>hits)(...[]);result=hits'
  assert.equal(runInNewContext(print(spread), {}), 1)
  assert.throws(Function(print('(() => {})(missing)')), ReferenceError)
  assert.throws(Function(print('((x=x)=>{})()')), ReferenceError)
  assert.throws(Function(print('(function({x}){})()')), TypeError)
  check('(()=>{})(); "use strict"; return this===undefined', false)
})

test('a single-use call alias preserves value or discard semantics', () => {
  assert.equal(print('(() => {const run = work; return run()})()'), 'work();\n')
  assert.equal(print('let f=()=>{let g=()=>work();return g()}'), 'let f = () => work();\n')
  assert.equal(print('let f=()=>{let g=()=>{work()};return g()}'), 'let f = () => {\n  work();\n};\n')
  check('let n=0;const work=()=>++n;const f=()=>{let g=()=>work();return g()};const h=()=>{let g=()=>{work()};return g()};return [f(),h(),n]', [1,undefined,2])
  check('let n=0;const work=()=>++n;const f=()=>{const g=()=>{work()};let v=g();return [v,n]};return f()', [undefined,1])
  check('let n=0;const task=()=>++n;const f=()=>{let g=()=>task();const x=g();return [x,g()]};return f()', [1,2])
  check('let n=0;const task=()=>++n;(()=>{let fn=task;fn()})(++n);return n', 2)
  assert.throws(Function(print('(()=>{let f=f;f()})()')), ReferenceError)
  check('const f=()=>{let g=()=>g;return g()};return typeof f()', 'function')
  check('const box={run(){return this===box}};with(box){return (()=>{let g=run;return g()})()}',false)
  check('let n=1;const f=()=>{const g=()=>eval("typeof g");return g()};return f()', 'function')
})

test('discarded async calls must not adopt a thenable returned by an expression statement', async () => {
  const source='let reads=0;const task=()=>({get then(){reads++}});(async()=>{const run=task;run()})();return reads'
  for (const compact of [false,true]) assert.equal(Function(print(source,true,compact))(), 0)
  assert.equal(await Function(print('return (async()=>{})()'))(), undefined)
  await assert.rejects(Function(print('return (async function(x=x){})()'))(), ReferenceError)
})

test('an empty array can disappear in a statement slot without dropping the control head', () => {
  assert.equal(print('with (scope) []', false), 'with (scope) [];\n')
  assert.equal(print('with (scope) []'), 'with (scope) ;\n')
  check('let n=0;with((n++,{})) [];return n', 1)
  check('let n=0;if(n) [];else n++; return n', 1)
  check('let n=0;with({}) [++n];return n', 1)
  assert.throws(Function(print('with(null) []')), TypeError)
})

test('an explicit non-strict caller read keeps the forwarding function frame',()=>{
  check('function work(){return work.caller.name}const f=()=>{const g=()=>work();return g()};return f()', 'g')
})
