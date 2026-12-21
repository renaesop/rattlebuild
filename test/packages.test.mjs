import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync} from '../index.mjs'

function execute(code,require=()=>{throw new Error('unexpected external')}) {
  const m={exports:{}}
  Function('module','exports','require',code)(m,m.exports,require)
  return m.exports
}
const options=(main,files,extra)=>({entryPoints:['main.js'],bundle:true,format:'cjs',write:false,plugins:[],
  files:{'main.js':main,...files},...extra})
function compile(...args) {
  return execute(buildSync(options(...args)).outputFiles[0].text)
}

test('package exports, self-references and imports select the matching condition in declaration order',async()=>{
  const files={
    'package.json':'{"name":"app","exports":{"./version":"./version.js"},"imports":{"#util/*":"./src/*.ts","#pkg":"lib"}}',
    'version.js':'export default 5',
    'src/math.ts':'export const n:number=17',
    'node_modules/lib/package.json':'{"exports":{".":{"require":"./c.cjs","custom":"./custom.js","import":"./e.mjs","default":"./missing.js"},"./*":"./src/*.js","./feature/*":"./features/*.js"}}',
    'node_modules/lib/c.cjs':'module.exports=1',
    'node_modules/lib/e.mjs':'export default 2',
    'node_modules/lib/custom.js':'export default 3',
    'node_modules/lib/features/value.js':'export default 16',
  }
  const source='import {n} from "#util/math"; import v from "app/version"; import a from "#pkg"; import b from "lib/feature/value"; export const result=[n,v,a,b,require("lib")]'
  assert.deepEqual(compile(source,files).result,[17,5,2,16,1])
  assert.deepEqual(compile(source,files,{conditions:['custom']}).result,[17,5,3,16,1])
  const {outputFiles:[out]}=await build(options(source,files,{format:'esm'}))
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(out.text))).result,[17,5,2,16,1])
})

test('unexported files, invalid package targets, cycles and malformed package metadata fail before loading a dependency',async()=>{
  for (const json of [
    '{"exports":{"./inner":null}}','{"exports":{".":"./inner.js"}}','{"exports":{"./*":"./../escape.js"}}',
    '{"exports":{"./*":"./%2e%2e/escape.js"}}','{"exports":{"./*":"./node_modules/escape.js"}}','{!',
  ]) {
    const loads=[]
    await assert.rejects(build(options('import "lib/inner"',{
      'node_modules/lib/package.json':json,'node_modules/lib/inner.js':'boom()','node_modules/escape.js':'boom()',
    },{plugins:[{name:'audit',setup(b){b.onLoad({filter:/node_modules/},a=>{loads.push(a.path)})}}]})),/resolve|package|target/i)
    assert.deepEqual(loads,[])
  }
  assert.throws(()=>compile('import "#a"',{'package.json':'{"imports":{"#a":"#b","#b":"#a"}}'}),/cycle|resolve/i)
})

test('package main fields, aliases and browser remapping respect platform and relative resolution',()=>{
  const files={
    'node_modules/demo/package.json':'{"main":"./main.cjs","module":"./module.js","browser":"./browser.js","extra":"custom.js"}',
    'node_modules/demo/main.cjs':'module.exports=1','node_modules/demo/module.js':'export default 2',
    'node_modules/demo/browser.js':'export default 3','node_modules/demo/custom.js':'export default 4',
    'package.json':'{"browser":{"./lib.js":"./client.js","disabled":false}}',
    'lib.js':'module.exports=6','client.js':'module.exports=7',
  }
  const entry='import value from "demo";export default value'
  assert.equal(compile(entry,files).default,3)
  assert.equal(compile(entry,files,{platform:'node'}).default,1)
  assert.equal(compile(entry,files,{mainFields:['absent','extra','main']}).default,4)
  assert.equal(compile('import x from "pkg/deep"; export default x',files,{alias:{pkg:'absent','pkg/deep':'demo'}}).default,3)
  assert.deepEqual(compile('module.exports=[require("./lib"),require("disabled")]',files),[7,{}])
  assert.equal(compile('module.exports=require("./lib")',files,{platform:'node'}),6)
  assert.throws(()=>compile('use()',files,{alias:{'pkg/../bad':'demo'}}),/alias/i)
})

test('CJS namespace objects preserve live getters, expose default and keep require identity',async()=>{
  const files={'c.cjs':'exports.n=21; exports.inc=()=>exports.n++'}
  const m=compile('import * as c from "./c.cjs"; import d from "./c.cjs"; export const refs=[c,d,require("./c.cjs")]; export function later(){return import("./c.cjs")}',files)
  const [ns,def,raw]=m.refs
  assert.equal(ns.default,raw)
  assert.equal(def,raw)
  assert.notEqual(ns,raw)
  assert.equal(await m.later(),ns)
  raw.inc()
  assert.equal(ns.n,22)
  assert.equal(Object.getOwnPropertyDescriptor(ns,'n').set,undefined)
  for(const value of ['null','void 0','123','true']) {
    const result=compile('import * as ns from "./v";export default [ns.default,require("./v")]',
      {'v.js':'module.exports='+value}).default
    assert.equal(result[0],result[1])
  }
})

test('literal module.require calls resolve inside the graph while unrelated methods stay untouched',()=>{
  const exports=compile('const get=module;get.exports=[module.require("./a"),module["require"]("./b"),module.require,({require(){return 8}}).require()]',
    {'a.js':'module.exports=21','b.js':'module.exports=13'})
  assert.deepEqual(exports,[21,13,undefined,8])
  assert.equal(compile('function read(module){return module.require("test")} module.exports=read({require:()=>42})',{}),42)
})

test('requiring an ES module observes __esModule and live bindings, with star re-exports from CommonJS',()=>{
  const mod=compile('module.exports=require("./bridge")',{
    'bridge.js':'export * from "./values"; export let v=1; export function inc(){v++}',
    'values.js':'module.exports={n:41,default:15}',
  })
  assert.equal(mod.n,41)
  assert.equal(mod.__esModule,true)
  assert.equal(Object.hasOwn(mod,'default'),false)
  assert.equal(Object.keys(mod).includes('__esModule'),false)
  mod.inc()
  assert.equal(mod.v,2)
})

test('an empty export keeps strict ESM semantics in other output formats',async()=>{
  for(const format of ['cjs','iife','esm']) for(const minify of [false,true]) {
    const source='export {}; var key=42; if(true){function key(){return 7}} capture(key,this)'
    const {outputFiles:[file]}=buildSync(options(source,{},{format,minify}))
    const seen=[]
    const capture=(...values)=>seen.push(values)
    if(format==='esm') {
      globalThis.capture=capture
      try { await import('data:text/javascript,'+encodeURIComponent(file.text)+'#'+minify) }
      finally { delete globalThis.capture }
    } else Function('capture',file.text).call({wrong:true},capture)
    assert.deepEqual(seen,[[42,undefined]])
  }
})
