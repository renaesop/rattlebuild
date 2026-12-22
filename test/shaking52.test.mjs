import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'
const shake=(src,opts={})=>transformSync(src,{treeShaking:true,...opts}).code
const run=(src,opts={})=>Function(shake(src,opts))()
const bundle=(src,opts={})=>buildSync({entryPoints:['entry.js'],files:{'entry.js':src},bundle:true,
  format:'esm',write:false,...opts}).outputFiles[0].text

test('tree shaking drops unused objects and classes with deferred method and instance bodies',()=>{
  const src=`
    let obj={x:1,get y(){throw 1},set z(v){hit(v)},async work(){effect()},['str']:true}
    const c=class { name=initialize(); get [null](){return other} [12](){side()} static [false]=2 }
    class D { field=unbound; static [undefined](){} }
    const empty={}; const list=[null,42,-7,{},class {}];
    let negative=-1n; var plain; let unused;
    function* items(){ yield f(1,2) }
    function wrapped(){return [1,2,3]}
  `
  assert.equal(shake(src),'')
  assert.match(transformSync(src,{treeShaking:false}).code,/initialize/)
  assert.equal(bundle('let n=-2;let b=-1n;var spare;'),'')
})

test('static initialization, computed keys, getters and spreads keep their effects',()=>{
  const src=`
    let seen=[]
    const key={toString(){seen.push('key');return 'k'}}
    const a={get n(){seen.push('get');return 1}}
    const b={...a}
    const c={x:seen.push('prop')}
    const d=class { [key]=seen.push('deferred'); static field=seen.push('static') }
    class E { static { seen.push('block') } }
    const f=class { [seen.push('method')](){} }
    const g={ [key](){} }
    const h=[seen.push('array')]
    return seen
  `
  for(const minify of [false,true]){
    assert.deepEqual(run(src,{minify}),['get','prop','key','static','block','method','key','array'])
    assert.throws(()=>run('const X=class{static ["prototype"]=3}',{minify}),TypeError)
    assert.throws(()=>run('let obj={x:later};let later=0',{minify}),ReferenceError)
    assert.throws(()=>run('let unused=+1n',{minify}),TypeError)
    assert.throws(()=>run('let obj={ [undefined]:1 };let undefined=2',{minify}),ReferenceError)
  }
})

test('only full initializers are removable and observable tails still run',()=>{
  const src=`
    const log=[]
    const x={m(){log.push(1)}}.m()
    const y=(class {static f(){log.push(2)}}).f()
    const z=[()=>log.push(3)][0]()
    const fn=(()=>log.push(4))()
    const a=[...{*[Symbol.iterator](){log.push(5)}}]
    return log
  `
  assert.deepEqual(run(src),[1,2,3,4,5])
  assert.throws(()=>run('let dead=class extends nullish{}'),ReferenceError)
  assert.throws(()=>run('const u=({get x(){throw 42}}).x'),e=>e===42)
})

test('removal of local reads respects lexical initialization and coercive operations',()=>{
  assert.equal(shake('let a,b;!a;void b;a===b;a!==b;a,b;a&&b;a||b;a??b;'),'')
  assert.throws(()=>run('typeof later;let later=1'),ReferenceError)
  assert.throws(()=>run('let x=typeof later!=="undefined";const later=42'),ReferenceError)
  assert.throws(()=>run('void absent'),ReferenceError)
  assert.equal(run('let log=0;let obj={valueOf(){log++;return 1}};+obj;obj==2;return log'),2)
  assert.equal(run('let a=1,b=2;return a+b'),3)
  assert.equal(run('var a;var a=1;return a'),1)
})

test('inactive references do not retain unused typeof comparisons in a bundle',()=>{
  assert.doesNotMatch(bundle('var hasValue=typeof value!=="undefined";if(false)send(hasValue)'),/var hasValue/)
  assert.match(bundle('const hasValue=typeof value!=="undefined";if(enabled)send(hasValue)'),/hasValue = typeof/)
  assert.throws(()=>run('const dead=typeof absent.key'),ReferenceError)
  assert.equal(run('const a=1;return eval("a")'),1)
})

test('tree shaking keeps live exports, directives, module effects, and imported bindings',async()=>{
  const src='const gone={a:1};export class Used {x=42} export const value={a:new Used().x}'
  const out=shake(src)
  assert.doesNotMatch(out,/gone/)
  const mod=await import('data:text/javascript,'+encodeURIComponent(out))
  assert.equal(new mod.Used().x,42)
  assert.equal(mod.value.a,42)
  assert.equal(run('let obj={};"use strict";return this')===globalThis,true)
  assert.doesNotMatch(bundle('function f(){log(import.meta.url,1)}run()'),/import\.meta/)
})

test('pretty output distinguishes an array tail comma from an elision',()=>{
  assert.equal(shake('return [\n 1,\n 2,\n]'),'return [\n  1,\n  2\n];\n')
  assert.deepEqual(run('return [\n,\n,\n]'),Array(2))
  assert.deepEqual(run('return [\n42,\n,\n]'),[42,,])
})

test('object shorthand keeps property names and avoids the prototype setter',()=>{
  const src='const x=41;const __proto__={v:1};return {x:x,__proto__:__proto__}'
  assert.match(shake(src),/return \{ x, __proto__: __proto__ \}/)
  assert.match(shake(src,{supported:{'object-extensions':false}}),/x: x/)
  const obj=run(src)
  assert.equal(obj.x,41)
  assert.equal(obj.v,1)
  assert.equal(Object.hasOwn(obj,'__proto__'),false)
})

test('sloppy script IIFEs support unqualified delete while strict inputs still reject it',()=>{
  const opts={format:'iife'}
  const src='let x;send(delete x)'
  const code=bundle(src,opts)
  assert.match(code,/  var x;/)
  const log=[]
  Function('send',code)(x=>log.push(x))
  assert.deepEqual(log,[false])
  assert.throws(()=>bundle('"use strict";'+src,opts),/delete/i)
  assert.throws(()=>bundle(src+';export {}',opts),/delete/i)
})

test('typeof guards can only discard a matching read excluded for undefined',()=>{
  for(const op of ['typeof x!=="undefined" && x','typeof x==="undefined" || x',
    '"object"==typeof x ? x : null','typeof x < "u" ? x : null','"u" <= typeof x || x']){
    assert.equal(bundle('var first='+op+';var first='+op,{format:'iife'}),'(() => {\n})();\n')
  }
  for(const op of ['typeof x!=="undefined" || x','typeof x==="undefined" && x',
    'typeof x > "u" && x','typeof x==="undefined" ? y : null','typeof x==="object" || x']){
    const code=bundle('var a='+op,{format:'iife'})
    assert.throws(Function(code),ReferenceError,op)
  }
  const kept=bundle('var x=read();var x=read();send(x)',{format:'iife'})
  const log=[]
  Function('read','send',kept)(()=>log.push('read'),n=>log.push(n))
  assert.deepEqual(log,['read','read',2])
})

test('class widening respects the internal immutable name, TDZ and observable effects',async()=>{
  const src='class A {static v=init()} class B extends A {m(){return B}} send(A.name,B.name,new B().m()===B)'
  const code=bundle(src,{format:'iife'})
  assert.match(code,/var A = class/)
  const log=[]
  Function('send','init',code)((...v)=>log.push(v),()=>log.push('init'))
  assert.deepEqual(log,['init',['A','B',true]])
  const before=bundle('read(C);class C{static x=side()}')
  assert.throws(()=>Function('read','side',before)(()=>{},()=>{}),ReferenceError)
  const live=bundle('export class C{static get owner(){return C}} export function change(){C=null}')
  const mod=await import('data:text/javascript,'+encodeURIComponent(live))
  const original=mod.C
  mod.change()
  assert.equal(original.owner,original)
})
