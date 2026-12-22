import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function emit(entry,provider,options={},name='main.js',extra={}) {
  return buildSync({
    write:false,bundle:true,format:'esm',entryPoints:[name],inject:['./lib/boot.js'],
    files:{[name]:entry,'lib/boot.js':provider,...extra},...options
  }).outputFiles[0].text
}

for(const bundle of [false,true]) {
  test('local dotted injection keeps the provider read separate from the injected call, bundle='+bundle,()=>{
    const source=`const log=api.send
      const relay=(...args)=>log.apply(api,args)
      export {relay as "api.send"}`
    const code=emit('api.send(3)',source,{bundle,format:undefined,supported:{'arbitrary-module-namespace-names':false}})
    assert.match(code,/var log = api\.send;/)
    assert.match(code,/relay\(3\);/)
    assert.doesNotMatch(code,/__inject|__rb\d|api\.send\(3\)/)
    const events=[]
    const api={send(x){events.push([this===api,x])}}
    Function('api',code)(api)
    assert.deepEqual(events,[[true,3]])
  })
}

test('self imports and quoted re-exports share one origin',()=>{
  const source=`function write(x){sink(x)}
    export {write as 'api.write'}
    export {'api.write' as 'api.copy'} from './boot.js'
    import {'api.copy' as alias} from './boot.js'
    export {alias as 'api.forward'}`
  const code=emit('api.write(1);api.copy(2);api.forward(3)',source)
  assert.match(code,/write\(1\);\nwrite\(2\);\nwrite\(3\);/)
  const events=[]
  Function('sink',code)(x=>events.push(x))
  assert.deepEqual(events,[1,2,3])
})

test('JSX dotted names bind the factory and fragment without implicit receivers',()=>{
  const code=emit('capture(<><b/></>)',`
    function element(tag,props,child){return [tag,child]}
    function group(){}
    export {element as 'React.createElement',group as 'React.Fragment'}
  `,{},'main.jsx')
  assert.match(code,/element\(group, null, .*element\("b", null\)/)
  const seen=[]
  Function('capture',code)(x=>seen.push(x))
  assert.equal(typeof seen[0][0],'function')
  assert.deepEqual(seen[0][1],['b',undefined])
})

test('import.meta paths use the longest binding and preserve property receivers',()=>{
  const code=emit('capture(import.meta,import.meta.a,import.meta.a.b,import.meta.a.c,import.meta.d)',
    `let root=1;let nested=2;let leaf=3;export {root as "import.meta",nested as "import.meta.a",leaf as "import.meta.a.b"}`)
  assert.match(code,/capture\(root, nested, leaf, nested\.c, root\.d\)/)
  let observed
  Function('capture',code)((...args)=>observed=args)
  assert.deepEqual(observed,[1,2,3,undefined,undefined])
})

test('unbundled TypeScript keeps injected side effects ahead of entry statements',()=>{
  const code=emit('record("main")','record("init")',{bundle:false},'main.ts')
  assert.equal(code,'record("init");\nrecord("main");\n')
  const seen=[]
  Function('record',code)(x=>seen.push(x))
  assert.deepEqual(seen,['init','main'])
})

test('local injection avoids capturing nested names and protects live bindings',()=>{
  const provider='export let value=1;export function next(){value++}'
  for(const bundle of [true,false]) {
    const code=emit('function read(value){return value}capture(value,read(5));next();capture(value)',provider,{bundle})
    const events=[]
    Function('capture',code)((...args)=>events.push(args))
    assert.deepEqual(events,[[1,5],[2]])
    assert.throws(()=>emit('value++',provider,{bundle}),/Cannot assign to "value"/)
  }
})

test('a CommonJS directive stays ahead of the injected initializer',()=>{
  const code=emit('capture(require("./child"), require("./child"))',
    'import bridge from "node:events"; export {bridge}',
    {platform:'node',format:'iife'},'main.js',{
      'child.js':'"use strict"; exports.data=bridge;exports.strict=(function(){return this})()===undefined'
    })
  assert.match(code,/["']use strict["'];\s+init_boot\(\);/)
  const events=[]
  const data={key:'value'}
  Function('require','capture',code)(path=>{events.push(path);return data},(a,b)=>events.push(a.data===data,a.strict,a===b))
  assert.deepEqual(events,['node:events',true,true,true])
})

test('injected external errors prevent a CommonJS body from running',()=>{
  const code=emit('require("./child");capture("main")',
    'import bridge from "node:events"; export {bridge}',
    {platform:'node',format:'iife'},'main.js',{'child.js':'"use strict";capture(bridge);exports.ok=true'})
  const events=[]
  assert.throws(()=>Function('require','capture',code)(path=>{events.push(path);throw Error("load failed")},x=>events.push(x)),/load failed/)
  assert.deepEqual(events,['node:events'])
})

for(const bundle of [false,true]) {
  test('injected modules keep strict writes and unbound calls in scripts, bundle='+bundle,()=>{
    const options={bundle,format:undefined}
    const strict=emit('capture(run())','export function run(){const obj=Object.freeze({});obj.x=2;return 1}',options)
    assert.throws(()=>Function('capture',strict)(()=>{}),TypeError)
    const bare=emit('capture(run())','export function run(){return this===undefined}',options)
    const events=[]
    Function('capture',bare)(x=>events.push(x))
    assert.deepEqual(events,[true])
    const del=emit('capture(run())','export const run=()=>delete Object.prototype',options)
    assert.throws(()=>Function('capture',del)(()=>{}),TypeError)
  })
}

test('an injected alias does not capture a same-spelled free reference or a nested parameter',()=>{
  const provider='function relay(){return 3};export {relay as "api.run"}'
  for(const bundle of [false,true]) {
    const code=emit('capture(typeof relay,api.run(),(relay=>api.run())(7))',provider,{bundle})
    const events=[]
    Function('capture',code)((...args)=>events.push(args))
    assert.deepEqual(events,[['undefined',3,3]])
  }
})

test('external provider forwards live getter reads and keeps method calls unbound',()=>{
  const code=emit('capture(require("./child"))',
    'import {invoke} from "node:events"; export {invoke as "api.run"}',
    {platform:'node',format:'iife'},'main.js',{
      'child.js':'"use strict";module.exports=[api.run(),api.run()]'
    })
  const seen=[]
  let count=0
  const dep={get invoke(){seen.push('get');return function(){'use strict';return [this===undefined,++count]}}}
  Function('require','capture',code)(path=>{seen.push(path);return dep},values=>seen.push(values))
  assert.deepEqual(seen,['node:events','get','get',[[true,1],[true,2]]])
})

test('ordinary functions in an injected module retain strict caller access checks',()=>{
  const provider='export function inspect(){return inspect.caller}'
  for(const bundle of [false,true]) {
    const code=emit('capture(inspect())',provider,{bundle,format:undefined})
    assert.throws(()=>Function('capture',code)(()=>{}),TypeError)
  }
})

test('a top-level injected arrow in ESM never captures loader arguments',async()=>{
  for(const bundle of [true,false]) {
    const code=emit('report(api.read())','const read=()=>typeof arguments;export {read as "api.read"}',{bundle})
    const source='let answer;function report(x){answer=x}\n'+code+'\nexport {answer}'
    const mod=await import('data:text/javascript,'+encodeURIComponent(source))
    assert.equal(mod.answer,'undefined')
  }
})
