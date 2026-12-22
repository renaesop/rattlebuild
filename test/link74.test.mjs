
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

function setup(source,files={},options={}) {
  return {bundle:true,write:false,entryPoints:['entry.js'],files:{'entry.js':source,...files},format:'esm',...options}
}
const code=options=>buildSync(options).outputFiles[0].text
const printed=options=>printBundle(options).outputFiles[0].text

test('a glob that includes its own entry exposes partial exports before the first import job',async()=>{
  const options=setup('exports.hit=1;exports.get=x=>require("./"+x+".js");exports.read=x=>import("./"+x+".js");'+
    'exports.partial=exports.get("entry").hit;exports.hit++')
  const {default:entry}=await import('data:text/javascript,'+encodeURIComponent(code(options)))
  assert.equal(entry.partial,1)
  assert.equal(entry.hit,2)
  assert.equal(entry.get('entry'),entry)
  const view=await entry.read('entry')
  assert.equal(view.default,entry)
  assert.equal(await entry.read('entry'),view)
  assert.throws(()=>entry.get('absent'),/Module not found/)
  await assert.rejects(entry.read('absent'),/Module not found/)
  const text=printed(options)
  assert.ok(text.includes('var init_ = __esm({'))
  assert.ok(text.includes('    init_();\n    init_2();'))
  assert.ok(text.includes('"./entry.js": () => require_entry()'))
})

test('unreachable for-await and recursive synchronous entry initialization preserve dependency order',()=>{
  const options=setup('require("./one");require("./two");require("./entry");track(3);if(false)for await(let x of y)await 42',
    {'one.js':'import "./two";track(2)','two.js':'track(1);if(false)for await(let x of y)await 0'},{format:'iife'})
  const events=[]
  Function('track',code(options))(x=>events.push(x))
  assert.deepEqual(events,[1,2,3])
  const text=printed(options)
  assert.ok(text.includes('    init_entry();'))
  assert.equal(text.split('if (false) for (let x of y) ;').length,3)
  assert.throws(()=>code(setup('require("./live")',{'live.js':'await work()'},{format:'iife'})),/await|asynchronous/i)
})

test('a computed module loader bypasses a local require but respects a local module',()=>{
  const options=setup('module.exports=(name,require)=>[module.require(name),module["require"]("pkg",7),'+
    'require(name),((module)=>module.require(name))({require:()=>42})]',{},{format:'cjs'})
  const calls=[],out={}
  Function('module','require',code(options))(out,(...args)=>calls.push(args))
  assert.deepEqual(out.exports('remote',()=>9),[1,2,9,42])
  assert.deepEqual(calls,[['remote'],['pkg',7]])
  const missing=code(setup('send(module.require(path))'))
  assert.throws(()=>Function('require','path','send',missing)(undefined,'missing',()=>{}),
    /Dynamic require of "missing" is not supported/)
  const custom=code(setup('module.require=x=>"user:"+x;module.exports=module.require(name)',{},{format:'cjs'}))
  const mod={}
  Function('module','name',custom)(mod,'local')
  assert.equal(mod.exports,'user:local')
})

test('external import jobs run after argument evaluation and reject on failed string conversion',async()=>{
  const options=setup('send([module.require("./obj.json"),require.resolve("remote"),module.require(name),'+
    'import("remote"),value=>import(value),read=>import(read())])',{'obj.json':'{"x":7}'},
    {external:['remote'],supported:{'dynamic-import':false}})
  const calls=[]
  const load=Object.assign(id=>{calls.push(id);return 23},{resolve:id=>'found:'+id})
  let result
  Function('require','send','name',code(options))(load,v=>{result=v},'now')
  assert.deepEqual(result.slice(0,3),[{x:7},'found:remote',23])
  const [, , ,later,read,run]=result
  const p=read({toString(){calls.push('string');return 'next'}})
  assert.deepEqual(calls,['now','string'])
  assert.throws(()=>run(()=>{throw Error('getter')}),/getter/)
  await assert.rejects(read(Symbol()),TypeError)
  assert.equal((await later).default,23)
  assert.equal((await p).default,23)
  assert.deepEqual(calls,['now','string','remote','next'])
  const text=printed(options)
  assert.ok(text.includes('__require.resolve("remote")'))
  assert.ok(text.includes('Promise.resolve().then(() => __toESM(__require(value)))'))
})

test('a lazy namespace re-export shares its view and distinct function declarations keep their bindings',async()=>{
  const options=setup('send(require("./barrel"),require("./left"),require("./right"))',{
    'barrel.js':'export * as ns from "./data";export class Box{};export function read(){}',
    'data.js':'export const value=8',
    'left.js':'export default function f(){} f.tag=5',
    'right.js':'export default async function f(){} f.tag=7'
  })
  let values
  Function('send',code(options))((...v)=>{values=v})
  assert.equal(values[0].ns.value,8)
  assert.equal(values[0].ns,values[0].ns)
  assert.deepEqual(values.slice(1).map(v=>v.default.tag),[5,7])
  assert.equal(values[2].default.name,'f')
  assert.equal(await values[2].default(),undefined)
  const text=printed(options)
  assert.ok(text.includes('ns: () => data_exports'))
  assert.ok(text.includes('async function f2()'))
  assert.ok(text.includes('    f2.tag = 7;'))
})

test('a namespace re-export keeps its identity across require and import',async()=>{
  const options=setup('send(require("./index").data,import("./data"))',{
    'index.js':'export * as data from "./data"',
    'data.js':'export var count=1;export function inc(){count++}'
  })
  let data,promise
  Function('send',code(options))((n,p)=>{data=n;promise=p})
  assert.equal(data,await promise)
  assert.equal(Object.getPrototypeOf(data),null)
  assert.equal(Reflect.set(data,'count',8),false)
  data.inc()
  assert.equal(data.count,2)
  assert.ok(printed(options).includes('data: () => data_exports'))
})

test('dead await removal preserves compound expressions and still diagnoses invalid syntax',()=>{
  const options=setup('require("./entry");if(false)for await(let x of y)await 4+track(x);else track(5)',{},{format:'iife'})
  const calls=[]
  Function('track',code(options))(x=>calls.push(x))
  assert.deepEqual(calls,[5])
  assert.ok(printed(options).includes('4 + track(x)'))
  assert.throws(()=>code(setup('if(false)for await(let x of y)await ;',{},{format:'iife'})),/Unexpected ";"/)
})
