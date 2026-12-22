import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

const output=(files,extra={},api=buildSync)=>api({bundle:true,format:'esm',write:false,
  entryPoints:['app.js'],files,...extra}).outputFiles[0].text
function events(files,options) {
  const values=[]
  Function('track',output(files,options))((...args)=>values.push(...args))
  return values
}

test('every contributing star path to the same binding is visited in dependency order',()=>{
  const files={
    'app.js':'import {value} from "./barrel";track(value)',
    'barrel.js':'export * from "left";export * from "right";export * from "unrelated"',
    'node_modules/left/package.json':'{"sideEffects":false}',
    'node_modules/right/package.json':'{"sideEffects":false}',
    'node_modules/unrelated/package.json':'{"sideEffects":false}',
    'node_modules/left/index.js':'export {value} from "leaf";track("left")',
    'node_modules/right/index.js':'export {value} from "leaf";track("right")',
    'node_modules/unrelated/index.js':'export const other=3;track("other")',
    'node_modules/leaf/index.js':'export const value=4;track("leaf")',
  }
  for(const minify of [false,true]){
    assert.deepEqual(events(files,{minify}),['leaf','left','right',4])
    assert.deepEqual(events({...files,'barrel.js':'export {value} from "left";export * from "right"'},{minify}),['leaf','left',4])
    assert.deepEqual(events(files,{minify,ignoreAnnotations:true}),['leaf','left','right','other',4])
  }
  assert.throws(()=>output({...files,'node_modules/right/index.js':'export const value=8'}),/ambiguous|multiple exports/i)
})

test('a dual entry package uses the selected file to decide when to initialize',()=>{
  for(const keep of [true,false]){
    const files={
      'app.js':'import {n} from "service";import "./middle";import "./consumer";track("body")',
      'middle.js':'track("middle")',
      'consumer.js':'require("service")',
      'node_modules/service/package.json':keep?'{"module":"alt.js","main":"main.js","sideEffects":["main.js"]}':
        '{"module":"alt.js","main":"main.js","sideEffects":["alt.js"]}',
      'node_modules/service/main.js':'export const n=7;track("main")',
      'node_modules/service/alt.js':'export const n=1;throw "wrong entry"',
    }
    assert.deepEqual(events(files),keep?['main','middle','body']:['middle','main','body'])
    const text=output(files,{},printBundle)
    assert.match(text,/var init_main = __esm\(/)
    assert.equal(text.match(/init_main\(\);/g)?.length,keep?2:1)
  }
})

test('a dynamic re-export initializes its retained dependencies once and keeps the namespace live',async()=>{
  for(const drop of [false,true]){
    const files={
      'app.js':'track(import("./public"),import("./public"))',
      'public.js':'export {value} from "./parts/index"',
      'parts/index.js':'export {value} from "./value";export {other} from "./other"',
      'parts/value.js':'export let value=7;export let unused=99;track("value")',
      'parts/other.js':'export let other=2;track("other")',
      'parts/package.json':drop?'{"sideEffects":false}':'{"sideEffects":["other.js"]}',
    }
    const log=events(files)
    assert.equal(log.length,2)
    const [first,second]=await Promise.all(log)
    assert.equal(first,second)
    assert.deepEqual(Object.keys(first),['value'])
    assert.equal(first.value,7)
    assert.equal(Object.getPrototypeOf(first),null)
    assert.throws(()=>{first.value=1},TypeError)
    assert.deepEqual(log.slice(2),drop?['value']:['value','other'])
    const text=output(files,{},printBundle)
    assert.match(text,/var init_public = __esm\(/)
    assert.doesNotMatch(text,/unused/)
    assert.equal(text.includes('init_other()'),!drop)
  }
})

test('synchronous and asynchronous consumers share initialization and cache a thrown value',async()=>{
  const files={
    'app.js':'track(require("./leaf"),require("./leaf"),import("./leaf"))',
    'leaf.js':'export let x=4;track("init")',
  }
  const [event,a,b,pending]=events(files)
  assert.equal(event,'init')
  assert.equal(a,b)
  assert.equal(a.__esModule,true)
  const ns=await pending
  assert.equal(ns.x,4)
  assert.notEqual(ns,a)
  assert.equal('__esModule' in ns,false)
  const errors=events({'app.js':'track(import("./bad"),import("./bad"))',
    'bad.js':'track("attempt");throw new Error("failed");export const n=5'})
  const results=await Promise.allSettled(errors)
  assert.deepEqual(errors.slice(2),['attempt'])
  assert.equal(results[0].status,'rejected')
  assert.equal(results[0].reason,results[1].reason)
  assert.equal(results[0].reason.message,'failed')
})

test('only referenced declarations cross a lazy boundary shared by static imports and require',()=>{
  const files={'app.js':'import {one} from "./lib";track(one(),require("./part"))',
    'lib.js':'export let one=()=>1;export let two=()=>2;export let unused=()=>0',
    'part.js':'import {two} from "./lib";export default two()'}
  const [n,view]=events(files)
  assert.equal(n,1)
  assert.equal(view.default,2)
  const code=output(files,{},printBundle)
  assert.doesNotMatch(code,/unused/)
  assert.match(code,/var one, two;/)
})

test('namespace property reads and requires can refer to one ESM initializer without merging their views',()=>{
  for(const suffix of ['ts','js']){
    const files={'app.js':'import * as api from "./values";const other=require("./values");track(api.item,other.item)',
      ['values.'+suffix]:'export const item=8;track("once")'}
    assert.deepEqual(events(files),['once',8,8])
    const plan=output(files,{},printBundle)
    assert.match(plan,/var init_values = __esm\(/)
    assert.match(plan,/track\(item, other.item\)/)
  }
})

test('a CommonJS caller sees the host marker and an own __proto__ getter on an ES module',()=>{
  const files={'app.js':'const value=require("./values.mjs");track(value,require("./empty.mjs"))',
    'values.mjs':'export const __proto__=5','empty.mjs':'export {}'}
  const opts={format:'cjs',platform:'node'}
  const [value,empty]=events(files,opts)
  assert.deepEqual(Object.keys(empty),[])
  assert.equal(empty.__esModule,true)
  assert.equal(value.__proto__,5)
  assert.equal(Object.getPrototypeOf(value),Object.prototype)
  assert.equal(typeof Object.getOwnPropertyDescriptor(value,'__proto__').get,'function')
  const printed=output(files,opts,printBundle)
  assert.match(printed,/\["__proto__"\]: \(\) => __proto__/)
  assert.match(printed,/var init_empty = __esm\(/)
})

test('shared declarations remain live while cycles, lexical errors and ambiguous captures stay isolated',async()=>{
  const copies=events({'app.js':'track(import("./shared"),require("./shared"))',
    'shared.js':'export let n=1;export const step=()=>n++'})
  const ns=await copies[0]
  copies[1].step()
  assert.equal(ns.n,2)
  ns.step()
  assert.equal(copies[1].n,3)
  const [cycle]=events({'app.js':'track(import("./a"))',
    'a.js':'import {b} from "./b"; export const a=b','b.js':'import {a} from "./a"; export const b=a'})
  await assert.rejects(cycle,ReferenceError)
  const [early]=events({'app.js':'track(import("./late"))',
    'late.js':'export const first=last; export const last=2'})
  await assert.rejects(early,ReferenceError)
  const [a,b]=events({'app.js':'track(require("./a"),require("./b"))',
    'a.js':'export const key=3','b.js':'export const key=5'})
  assert.deepEqual([a.key,b.key],[3,5])
})

test('generated helpers cannot capture a free name introduced by define',()=>{
  const code=output({'app.js':'track(require("./leaf").value,HOOK)','leaf.js':'export const value=3'},
    {define:{HOOK:'__esm'}})
  const values=[]
  Function('track','__esm',code)((...args)=>values.push(...args),42)
  assert.deepEqual(values,[3,42])
})
