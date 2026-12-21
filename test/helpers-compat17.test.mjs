import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from '../index.mjs'

const legacy = {target:'es2015',supported:{'const-and-let':false,'new-target':false,'for-of':false}}
function lower(input, options) {
  const {code} = transformSync(input,options)
  assert.doesNotMatch(code,/\b(?:const|let)\s+[$\w]|\bnew\s*\.\s*target\b/)
  return code
}

test('generated class storage preserves the lexical name during and after initialization',()=>{
  const source = `
    var log = [], read = () => Item;
    try { read() } catch (e) { log.push(e.name) }
    class Item {
      #n = 42;
      #read() { return this.#n }
      get() { return this.#read() }
      static [(log.push("key"), "own")] = Item;
      static {
        try { read() } catch (e) { log.push(e.name) }
        log.push(Item === this, this.name)
      }
    }
    var saved = Item;
    Item = 0;
    return [log, read(), saved.own === saved, new saved().get()];
  `
  for(const target of ['edge13','safari10','firefox45']) {
    for(const minify of [false,true]) {
      const code = transformSync(source,{target,minify}).code
      assert.doesNotMatch(code,/\b(?:const|let)\s+[$\w]/)
      assert.deepEqual(Function(code)(),[['ReferenceError','key','ReferenceError',true,'Item'],0,true,42])
    }
  }
})

test('failed class initialization leaves a captured declaration uninitialized',()=>{
  const code = lower(`
    var read;
    try {
      read = () => C;
      class C { static { throw 42 } }
    } catch (e) { if (e !== 42) throw e }
    return read;
  `,legacy)
  assert.throws(Function(code)(),ReferenceError)
})

test('default class exports remain live and no user text is rewritten',async()=>{
  const code = lower(`
    export default class Cell {
      static value = "const:=let";
      static #n = 42;
      static read(){return Cell.#n}
    }
    export function reset(){Cell = 0}
  `,legacy)
  const mod = await import('data:text/javascript,'+encodeURIComponent(code))
  const original = mod.default
  assert.equal(original.value,'const:=let')
  assert.equal(original.name,'Cell')
  mod.reset()
  assert.equal(mod.default,0)
  assert.equal(original.read(),42)
})

test('legacy async functions are callable before their declaration and cannot be constructed',async()=>{
  for(const options of [legacy,{target:'edge13'}]) {
    const code = lower(`
      "use strict";
      var value = sum.call({n:40}, 2);
      return [value, sum];
      async function sum(x) {return this.n + await x}
    `,options)
    const [result,sum] = Function(code)()
    assert.equal(await result,42)
    assert.equal(sum.length,1)
    assert.equal(sum.name,'sum')
    assert.equal(await sum.call({n:2},40),42)
    assert.throws(()=>new sum(0),TypeError)
  }
})

test('generated async captures and nested iterators have separate storage',async()=>{
  const source = `
    async function sum(x) {
      var result = [];
      var add = async y => this.n + arguments[0] + await y;
      for await (var a of [1,2]) {
        for await (var b of [3,4]) {
          result.push(await add(a+b));
          break;
        }
      }
      return result;
    }
    return sum.call({n:30}, 8);
  `
  for(const options of [legacy,{target:'edge13'}]) {
    const code = lower(source,options)
    assert.deepEqual(await Function(code)(),[42,43])
  }
})

test('forbidden source features remain diagnostics and synthesized declarations do not mask them',()=>{
  assert.throws(()=>transformSync('const x=1;class C{static v=x}',legacy),/Transforming const/)
  assert.throws(()=>transformSync('function f(){return new.target}',legacy),/new.target/)
  assert.throws(()=>transformSync('for(var v of list)use(v)',legacy),/for-of/)
  assert.throws(()=>transformSync('export async function f(){}',legacy),/support|new.target/)
  assert.throws(()=>transformSync('{async function f(){}}',legacy),/support|new.target/)
  assert.throws(()=>transformSync('function f(){} async function f(){}',legacy),/support|new.target/)
})

test('legacy method wrappers preserve names, nested hoisting, and strict receivers',async()=>{
  const code = lower(`
    function invoke(){
      "use strict";
      return [check(), check];
      async function check(){return this === void 0}
    }
    var a = async function(x){return x};
    var o = {run: async function(){return this === o}};
    var pair = invoke();
    return [a.name, o.run.name, pair[1].name, pair[0], o.run()];
  `,legacy)
  assert.deepEqual(await Promise.all(Function(code)()),['a','run','check',true,true])
  assert.throws(()=>transformSync('var f=async function g(){return g()}',legacy),/support|new.target/)
  assert.throws(()=>transformSync('async function g(){}export var f=g',legacy),/support|new.target/)
})

test('fixed arity capture and private helpers do not need rest parameters',async()=>{
  const code = lower(`
    class C {
      #read(x){return x}
      get(){var read=async x=>this.#read(await x);return read(42)}
    }
    return new C().get();
  `,{target:'es2015',supported:{'rest-argument':false,'array-spread':false,'const-and-let':false}})
  assert.doesNotMatch(code,/\.\.\./)
  assert.equal(await Function(code)(),42)
})

test('compiler-owned locals cannot be redirected through a with object',()=>{
  assert.throws(()=>transformSync('with (items) {class C {static n=1}}',legacy),/support|with/)
})
