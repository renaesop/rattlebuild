import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const output=(source,format='esm',overrides={},files={})=>buildSync({
  entryPoints:['entry.js'],files:{'entry.js':source,...files},write:false,bundle:true,format,...overrides
}).outputFiles[0].text
const moduleFor=code=>import('data:text/javascript,'+encodeURIComponent(code))
const unreachable='if(false) await foo; if(false) for await (foo of bar);'

test('entry-level await and for-await can stay in an ES module',async()=>{
  assert.equal(output('await foo; for await (foo of bar);'),
    '// entry.js\nawait foo;\nfor await (foo of bar) ;\n')
  assert.equal(output(unreachable),'// entry.js\nif (false) await foo;\nif (false) for await (foo of bar) ;\n')
  for(const minifyWhitespace of [false,true]) {
    const code=output('export let total=await Promise.resolve(40);for await(const n of [1,1])total+=n','esm',{minifyWhitespace})
    assert.equal((await moduleFor(code)).total,42)
  }
})

test('synchronous formats drop only unreachable await keywords and produce parseable code',()=>{
  for(const format of ['iife','cjs']) {
    for(const bundle of [false,true]) {
      const code=output(unreachable,format,{bundle})
      assert.doesNotMatch(code,/\bawait\b/)
      Function(code)()
      const source='if(false) await fail();else record(1);false && await fail()'
      for(const minifyWhitespace of [false,true]) {
        const events=[]
        Function('record',output(source,format,{bundle,minifyWhitespace}))(x=>events.push(x))
        assert.deepEqual(events,[1])
      }
    }
    const code=transformSync(unreachable,{format}).code
    assert.doesNotMatch(code,/\bawait\b/)
    Function(code)()
  }
})

test('top-level await is detected in expressions and nested statements of synchronous formats',()=>{
  for(const source of ['await run()','if (test) await run()','value = (1 + await run())',
    'for await (const x of items) read(x)','if (false) await run(); else await other()',
    '{ await using x = open() }','if ((await check(), false)) await run()']) {
    for(const format of ['cjs','iife']) {
      assert.throws(()=>output(source,format),/top-level await/i,source)
      assert.throws(()=>transformSync(source,{format}),/top-level await/i,source)
    }
    assert.throws(()=>output(source,'esm',{target:'es2021'}),/top-level await/i,source)
  }
})

test('target lowering removes dead await after module strictness checks',()=>{
  assert.equal(output(unreachable,'esm',{target:'es2021'}),
    '// entry.js\nif (false) foo;\nif (false) for (foo of bar) ;\n')
  assert.throws(()=>output('with(obj) foo(); if(false) await run()','cjs'),/With statements cannot be used/)
  assert.throws(()=>output('if (false) await run();await read()','cjs'),/top-level await/i)
})

test('nested functions and property names do not make an entry asynchronous',async()=>{
  for(const format of ['cjs','iife']) {
    const code=output('record(async function(){return (await Promise.resolve({await:42})).await})',format)
    let fn
    Function('record',code)(x=>fn=x)
    assert.equal(await fn(),42)
  }
})

test('a static ES import chain waits for its dependency and propagates rejection',async()=>{
  const entry='import {value} from "./a"; export const result=value+1'
  const files={'a.js':'import {n} from "./b"; export const value=n+1',
    'b.js':'export const n=await Promise.resolve(40)'}
  assert.equal((await moduleFor(output(entry,'esm',{},files))).result,42)
  files['b.js']='export const n=await Promise.reject(new Error("dependency failed"))'
  await assert.rejects(moduleFor(output(entry,'esm',{},files)),/dependency failed/)
})

test('async dependencies reject synchronous require and support independent ES imports',async()=>{
  const files={'lib.js':'export const n=await Promise.resolve(1)'}
  assert.throws(()=>output('require("./lib")','esm',{},files),/top-level await|asynchronous module/i)
  assert.throws(()=>output('import "./lib"','cjs',{},files),/top-level await/i)
  const mod=await moduleFor(output('import {n} from "./lib";import {m} from "./other";export const sum=n+m','esm',{},{
    ...files,'other.js':'export const m=await Promise.resolve(2)',
  }))
  assert.equal(mod.sum,3)
})

test('dead for-await bodies do not force a directive but live strict-mode writes still throw',()=>{
  assert.equal(output(unreachable,'cjs'),'// entry.js\nif (false) foo;\nif (false) for (foo of bar) ;\n')
  assert.equal(output(unreachable,'iife'),'(() => {\n  // entry.js\n  if (false) foo;\n  if (false) for (foo of bar) ;\n})();\n')
  for(const format of ['cjs','iife']) {
    for(const source of [
      'if (false) await foo; else frozen.value = 1',
      'if (false) for await (const foo of bar); frozen.value = 1',
      'if ((frozen.value = 1, false)) await foo',
    ]) {
      const run=Function('frozen',output(source,format))
      assert.throws(()=>run(Object.freeze({})),TypeError,source)
    }
  }
})
