import assert from 'node:assert/strict'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync, transformSync} from '../index.mjs'

const code = (source, options = {}) => transformSync(source, {minifySyntax:true,treeShaking:true,...options}).code
const bundle = (source, files = {}, options = {}) => buildSync({
  entryPoints:['entry.js'], absWorkingDir:'/', bundle:true, minifySyntax:true, format:'esm',
  write:false, files:{'entry.js':source,...files}, ...options,
}).outputFiles[0].text
const helpers = 'function same(v){return v} function discard(){} '

test('a plain argument read survives removing an identity call, locally and across direct imports', () => {
  for (const linked of [false,true]) {
    const input = 'same(item); record(discard(...values),same(item));'
    const output = linked ? bundle('import {same,discard} from "./lib.js";'+input,
      {'lib.js':'export function same(v){return v} export function discard(){}'}) : code(helpers+input)
    assert.doesNotMatch(output,/\b(?:same|discard)\b/)
    assert.match(output,/item;\nrecord\(\(\[\.\.\.values\], void 0\), item\);/)
    const events = []
    const values = {*[Symbol.iterator](){events.push('iterate');yield 1}}
    Function('values','item','record',output)(values,9,(...args)=>events.push(args))
    assert.deepEqual(events,['iterate',[undefined,9]])
    assert.throws(() => Function('values','record',output)(values,()=>{}),ReferenceError)
    assert.deepEqual(events,['iterate',[undefined,9]])
  }
})

test('an identity call with spread consumes all values and can throw before later arguments', () => {
  const output = code(helpers+'record(same(...items),step())')
  const events = []
  const run = items => Function('record','items','step',output)((...args)=>events.push(args),items,()=>{events.push('step');return 4})
  run({*[Symbol.iterator](){events.push(1);yield 2;events.push(3);yield 5}})
  assert.deepEqual(events,[1,3,'step',[2,4]])
  assert.throws(()=>run({*[Symbol.iterator](){yield 6;throw Error('stop')}}),/stop/)
  assert.deepEqual(events,[1,3,'step',[2,4]])
})

test('preserve reference barriers and shadow bindings when simplifying named arguments', () => {
  for (const input of ['typeof same(missing)','typeof (same(missing))','delete (same(missing))'])
    assert.throws(Function(code(helpers+input)),ReferenceError)
  const shadowed = code(helpers+'function test(same){same(item)} test(record)')
  const events = []
  Function('record','item',shadowed)(x=>events.push(x),11)
  assert.deepEqual(events,[11])
  const indirect = code(helpers+'record((same(eval))("typeof local"))')
  Function('record','local',indirect)(x=>assert.equal(x,'undefined'),1)
})

test('only the final top-level function body is instantiated, even across calls', () => {
  const source = 'function f(){return 1} record(f()); function f(){return 2} record(f()); function f(){return 3}'
  const output = bundle(source)
  assert.doesNotMatch(output,/return [12]/)
  const events = []
  Function('record',output)(x=>events.push(x))
  assert.deepEqual(events,[3,3])
  const nested = bundle('function f(){return 1} record(f()); if(flag){function f(){return 2}} record(f())')
  Function('record','flag',nested)(x=>events.push(x),false)
  assert.deepEqual(events,[3,3,1,1])
})

test('an explicit pure comment covers a complete call target but preserves argument side effects', () => {
  const source = 'function value(){} let dead=/* @__PURE__ */ make(value); let nested=[0,/* #__PURE__ */ new Build(value),1]; let live=/* @__PURE__ */ make(step())'
  const result = code(source,{minifySyntax:false})
  assert.equal(result,'let live = /* @__PURE__ */ make(step());\n')
  const events = []
  Function('make','step',result)(x=>events.push(x),()=>{events.push('step');return 8})
  assert.deepEqual(events,['step',8])
  const ignored = code(source,{minifySyntax:false,ignoreAnnotations:true})
  assert.match(ignored,/make\(value\)/)
  assert.match(ignored,/new Build\(value\)/)
  assert.doesNotMatch(ignored,/__PURE__/)
  const tdz = code('let x = /* @__PURE__ */ make(value); let value=0',{minifySyntax:false})
  assert.throws(()=>Function('make',tdz)(()=>{}),ReferenceError)
})

test('source annotations cover a complete expression, configured pure names only their own call', () => {
  const chained='let lost=/* @__PURE__ */ outer(side()).method(1)'
  const opts={minifySyntax:false}
  assert.equal(code(chained,opts),'')
  assert.equal(code(chained,{...opts,ignoreAnnotations:true}),'let lost = outer(side()).method(1);\n')
  const configured=code('let needed=outer().method(1)',{...opts,pure:['outer']})
  assert.match(configured,/outer\(\)\.method\(1\)/)
  const live=code('let used=/* @__PURE__ */ outer(side()).method(step())',opts)
  const events=[]
  Function('outer','side','step',live)(()=>({method(x){events.push(x)}}),()=>events.push('side'),()=>{events.push('arg');return 2})
  assert.deepEqual(events,['side','arg',2])
  assert.equal(code('let x=(/* @__PURE__ */ f)(arg)',opts),'let x = f(arg);\n')
  assert.equal(code('let y=/* ordinary */ build(arg);',opts),'let y = (\n  /* ordinary */\n  build(arg)\n);\n')
})

test('discarded calls iterate before evaluating later arguments and preserve getter failures', () => {
  const events=[]
  const items={
    get [Symbol.iterator]() {
      events.push('iterator')
      return function () {
        events.push('open')
        return {next(){events.push('next'); return {get done(){events.push('done');return false},get value(){throw Error('value')}}}}
      }
    },
  }
  for (const source of ['discard(step(1),...items,step(2))', 'use(discard(step(1),...items,step(2)))']) {
    events.length=0
    const output=code(helpers+source)
    assert.throws(()=>Function('use','step','items',output)(()=>events.push('use'),x=>events.push(x),items),/value/)
    assert.deepEqual(events,[1,'iterator','open','next','done'])
  }
})

test('only a compiler-generated default JSX fragment can be discarded with its unused children',()=>{
  const input='function Leaf(){} let one=<Leaf/>;let pair=<>{one}</>;let live=<Leaf/>; use(live)'
  const opts={loader:'jsx',minifySyntax:false}
  const output=code(input,opts)
  assert.doesNotMatch(output,/\b(?:one|pair|Fragment)\b/)
  assert.match(output,/React\.createElement\(Leaf, null\)/)
  for (const extra of [{ignoreAnnotations:true},{jsxSideEffects:true}]) {
    assert.match(code(input,{...opts,...extra}),/React\.Fragment/)
  }
  for (const source of [
    'let x=/* @__PURE__ */ React.createElement(React.Fragment,null)',
    'const React=runtime;let x=<></>',
  ]) {
    const result=code(source,opts)
    const runtime={get Fragment(){throw Error('read')},createElement(){}}
    const invoke=Function(source.startsWith('const')?'runtime':'React',result)
    assert.throws(()=>invoke(runtime), /read/)
  }
  const events=[]
  const emitted=code('let dropped=<>{step()}</>',opts)
  Function('React','step',emitted)({createElement(){}},()=>events.push('step'))
  assert.deepEqual(events,['step'])
})

test('hoisted closures cannot read a later lexical binding through an initializer',()=>{
  const output=bundle('function read(){return value} let value=read(); record(value)')
  assert.throws(()=>Function('record',output)(()=>{}),ReferenceError)
})

test('return inside an unused label removes following statements but cannot bypass finally or a labelled break',()=>{
  const source = 'function run(){block:{hit(1);return} dead()} run()'
  const output=code(source,{treeShaking:false})
  assert.doesNotMatch(output,/dead\(/)
  const events=[]
  Function('hit',output)(x=>events.push(x))
  const branches = code(`
    function test(skip) {
      try {
        block:{ if(skip) break block; hit(2); return 3 }
        hit(4)
      } finally { hit(5) }
    }
    hit(test(false))
    hit(test(true))
  `,{treeShaking:false})
  Function('hit',branches)(x=>events.push(x))
  assert.deepEqual(events,[1,2,5,3,4,5,undefined])
  const tdz=code('function check(){block:{capture(x);return}let x}check()', {treeShaking:false})
  assert.throws(()=>Function('capture',tdz)(()=>{}),ReferenceError)
})

test('unused literal array bindings respect rest, elisions, writes, defaults and user iterators',()=>{
  const output=bundle('var [x] = []; var [,y,...z] = [...[1,2],3]; var [,,a]=[,,3]; record("kept")')
  assert.equal(output,'// entry.js\nrecord("kept");\n')
  const events=[]
  const retained=bundle('var [a,...b] = [1,2,3]; var [x=step()] = []; var [y] = items; record(a,b)')
  const items={*[Symbol.iterator](){try{events.push('read');yield 1} finally {events.push('close')}}}
  Function('step','items','record',retained)(()=>events.push('default'),items,(...args)=>events.push(args))
  assert.deepEqual(events,['default','read','close',[1,[2,3]]])
  const failure=bundle('var [x] = [...bad]; record(1)')
  assert.throws(()=>Function('bad','record',failure)({},()=>{}),TypeError)
  for (const assignment of ['Array.prototype[Symbol.iterator]=custom','Array[p][iterator]=custom',
    'let alias=Array; alias[p][iterator]=custom']) {
    const custom=bundle(assignment+'; var [value]=[1]')
    const seen=[]
    runInNewContext(custom,{p:'prototype',iterator:Symbol.iterator,custom:function*(){seen.push('custom');yield 1}})
    assert.deepEqual(seen,['custom'])
  }
})

test('only an unshadowed standard class heritage is eligible for removal',()=>{
  assert.equal(bundle('class Child extends Iterator {} record(0)'),'// entry.js\nrecord(0);\n')
  const shadow=bundle('const Iterator=notAConstructor; class Child extends Iterator {}')
  assert.throws(()=>Function('notAConstructor',shadow)({}),TypeError)
  const user=bundle('class Child extends Custom {}')
  assert.throws(()=>Function('Custom',user)({}),TypeError)
  const computed=bundle('class Child extends Iterator {static [effect()] = 0}')
  const events=[]
  Function('Iterator','effect',computed)(class {},()=>events.push('computed'))
  assert.deepEqual(events,['computed'])
})
