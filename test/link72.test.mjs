import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

function emit(source,options={},build=buildSync,files={}) {
  return build({entryPoints:['entry.js'],files:{'entry.js':source,...files},write:false,bundle:false,format:'cjs',...options}).outputFiles[0].text
}

for(const format of ['cjs','iife'])test(format+' conversion forwards string aliases and shares a single host namespace',()=>{
  const src='import {"a b" as value} from "./lib"; export {value as "x y"}; export * as "the library" from "./lib"'
  const opts={format,globalName:format==='iife'?'Library':undefined,supported:{'arbitrary-module-namespace-names':false}}
  const printed=emit(src,opts,printBundle)
  assert.match(printed,/"the library": \(\) => the_library/)
  assert.match(printed,/"x y": \(\) => import_lib\["a b"\]/)
  assert.match(printed,/var import_lib = require\("\.\/lib"\);/)
  assert.match(printed,/var the_library = __toESM\(require\("\.\/lib"\)\);/)
  for(const minifyWhitespace of [false,true]){
    const mod={exports:{}},seen=[]
    let n=1
    const obj={get 'a b'(){seen.push('read');return n}}
    const code=emit(src,{...opts,minifyWhitespace})
    const api=Function('module','require',code+'\nreturn '+(format==='cjs'?'module.exports':'Library'))(
      mod,path=>{seen.push(path);return obj})
    assert.deepEqual(seen,['./lib'])
    assert.equal(api['the library'].default,obj)
    assert.equal(api['x y'],1)
    n=9
    assert.equal(api['the library']['a b'],9)
    assert.deepEqual(seen,['./lib','read','read'])
  }
})

test('mixed imports retain method receivers, named calls, evaluation order and delayed dynamic failures',async()=>{
  const src='import "start"; import {read} from "lib"; import * as ns from "lib"; export * from "exported"; send(read(),ns.read(),import("later"))'
  const opts={supported:{'dynamic-import':false}}
  const printed=emit(src,opts,printBundle)
  assert.match(printed,/var import_start = require\("start"\);/)
  assert.match(printed,/\(0, import_lib\.read\)\(\), ns\.read\(\)/)
  assert.match(printed,/Promise\.resolve\(\)\.then\(\(\) => __toESM\(require\("later"\)\)\)/)
  const mod={exports:{}},events=[],lib={read(){return this}},extra={answer:21}
  let args
  Function('module','require','send',emit(src,opts))(mod,key=>{
    events.push(key)
    if(key==='later')throw Error('late failure')
    return {lib,exported:extra}[key]
  },(...values)=>args=values)
  assert.deepEqual(events,['start','lib','exported'])
  assert.equal(args[0],undefined)
  assert.equal(args[1].default,lib)
  extra.answer=42
  assert.equal(mod.exports.answer,42)
  await assert.rejects(args[2],/late failure/)
  assert.deepEqual(events,['start','lib','exported','later'])
})

test('namespace aliases reserve the generated locals without capturing same-spelled bindings',async()=>{
  const files={'nested.js':'export * as foo from "path2";let foo=1;export {foo as value}'}
  const src='import * as ns from "./nested";send(ns.foo,ns.value);export * as item from "path1";let item=2;export {item as local}'
  const opts={bundle:true,format:'esm',external:['path1','path2'],target:'es2019'}
  const code=emit(src,opts,buildSync,files)
  assert.match(code,/import \* as foo from "path2";\nvar foo2 = 1;/)
  assert.match(code,/import \* as item from "path1";\nsend\(foo, foo2\);\nlet item2 = 2;/)
  const path='data:text/javascript,export const x=42'
  const runtime=emit(src.replace('send(ns.foo,ns.value)','export const values=[ns.foo.x,ns.value]').replace('path1',path),
    {...opts,external:[path]},buildSync,{'nested.js':files['nested.js'].replace('path2',path)})
  const api=await import('data:text/javascript,'+encodeURIComponent(runtime))
  assert.deepEqual(api.values,[42,1])
  assert.equal(api.local,2)
  assert.equal(api.item.x,42)
})

test('nested var initializers run in place with independent names in linked ES modules',()=>{
  const files={'dep.js':'export function see(x){record(x)};{var n=1} see(n)'}
  const src='import {see} from "./dep";see(n);{var n=2} see(n);function local(){var n=3;return n}see(local())'
  const code=emit(src,{bundle:true,format:'esm'},buildSync,files)
  assert.match(code,/\{\n  n = 1;\n\}\nvar n;/)
  assert.match(code,/\{\n  n2 = 2;\n\}\nvar n2;/)
  assert.match(code,/function local\(\) \{\n  var n = 3;/)
  const calls=[]
  Function('record',code)(x=>calls.push(x))
  assert.deepEqual(calls,[1,undefined,2,3])
})

test('loop declarations in a required ESM are live before, during and after initialization',()=>{
  const files={'dep.js':[
    'var first=1;for(var i=0;i<2;i++) {var last=i}',
    'if(false)var skipped=1; else var selected=2',
    'do var next=selected+1;while(false);',
    'for(var key in {x:9}) var x=key; for(var key of [5]) var y=key;',
    'export {first,i,last,skipped,selected,next,x,y}'
  ].join('\n')}
  const code=emit('const a=require("./dep");record(a,require("./dep"))',{bundle:true,format:'esm'},buildSync,files)
  assert.match(code,/var first, last, i, skipped, selected, next, x, key, y, key;/)
  let result
  Function('record',code)((a,b)=>{assert.equal(a,b);result=a})
  assert.deepEqual([result.first,result.i,result.last,result.skipped,result.selected,result.next,result.x,result.y],
    [1,2,1,undefined,2,3,'x',5])
})

test('try and catch assignments retain their branch, shadowing and local loader',()=>{
  const opts={format:'esm',bundle:true}
  const code=emit('try {var load=require;record(load("start"))} catch (e) {record(e.message)}',opts)
  assert.match(code,/try \{\n  load = __require;/)
  assert.match(code,/\nvar load;\n/)
  const trace=[]
  Function('record','require',code)(x=>trace.push(x),x=>x)
  Function('record','require',code)(x=>trace.push(x),()=>{throw Error('unavailable')})
  assert.deepEqual(trace,['start','unavailable'])
  const local=emit('record((require=>require("virtual"))(k=>k+"!"))',opts)
  assert.match(local,/require2\("virtual"\)/)
  Function('record',local)(x=>trace.push(x))
  assert.equal(trace.at(-1),'virtual!')
})

test('a side-effect import can share one module var across alternative loads without capturing globals',()=>{
  const opts={format:'esm',bundle:true}
  const files={'dep.js':'try { var item=require("./leaf"); report(item) } catch(e) { var item=17; report(item) }',
    'leaf.js':'module.exports=next()'}
  const code=emit('import "./dep"',opts,buildSync,files)
  assert.match(code,/\ntry \{\n  item = require_leaf\(\);/)
  assert.match(code,/\nvar item;\n/)
  const trace=[]
  for(const next of [()=>14,()=>{throw Error('stop')}]){
    Function('next','report',code)(next,x=>trace.push(x))
  }
  assert.deepEqual(trace,[14,17])
  const guarded=emit('import "./dep";report(item)',opts,buildSync,files)
  Function('next','report','item',guarded)(()=>12,x=>trace.push(x),99)
  assert.deepEqual(trace,[14,17,12,99])
})

test('nested var collisions preserve inferred function names and object shorthand keys',()=>{
  const opts={format:'esm',bundle:true}
  const files={'dep.js':'export function say(x){send(x)}; var local=42;say(local)'}
  for(const [src,expected] of [
    ['{var local=function(){}}say(local.name)','local'],
    ['{var local=12}say({local})',{local:12}]
  ]) {
    const code=emit('import {say} from "./dep";'+src,opts,buildSync,files)
    const seen=[]
    Function('send',code)(x=>seen.push(x))
    assert.deepEqual(seen,[42,expected])
  }
})
