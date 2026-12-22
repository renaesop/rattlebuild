import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function build(files,options={}){
  return buildSync({files,entryPoints:['main.ts'],write:false,bundle:true,format:'esm',...options}).outputFiles[0].text
}
function records(code){
  const calls=[]
  Function('record',code)((...args)=>calls.push(args))
  return calls
}

test('the defining enum supplies alias, export-star and namespace imports',()=>{
  const files={
    'modes.ts':'enum Mode { Slow=3, Fast=Slow+1 } export {Mode as Kind}; export enum Label { Name="spring" }',
    'public.ts':'export * from "./modes"',
    'main.ts':'import {Kind as K} from "./public";import * as modes from "./modes";record(K.Slow,K["Fast"],modes.Label.Name)'
  }
  assert.equal(build(files),'// main.ts\nrecord(3 /* Slow */, 4 /* Fast */, "spring" /* Name */);\n')
  assert.deepEqual(records(build(files,{minify:true})),[[3,4,'spring']])
  assert.match(build(files,{treeShaking:false}),/var Mode = /)
})

test('the import binding is distinct from parameters, keys and labels',()=>{
  const files={
    'modes.ts':'export const enum Kind { Id=5 }',
    'main.ts':'import {Kind} from "./modes"; function f(Kind){return Kind.Id}record("☁",Kind.Id,f({Id:9}), {Kind:1}.Kind)'
  }
  const code=build(files)
  assert.doesNotMatch(code,/var Kind = /)
  assert.deepEqual(records(code),[['☁',5,9,1]])
})

test('an imported object that escapes in any consumer can still change before another read',()=>{
  const files={
    'modes.ts':'export enum Kind { Id=5 }',
    'mutate.ts':'import {Kind as Value} from "./modes";function alter(x){x.Id++}alter(Value)',
    'main.ts':'import "./mutate";import {Kind} from "./modes";record(Kind.Id)'
  }
  assert.deepEqual(records(build(files)),[[6]])
  files['mutate.ts']='import {Kind as Value} from "./modes"; Value.Id=17'
  assert.deepEqual(records(build(files)),[[17]])
  files['mutate.ts']='import {Kind as Value} from "./modes"; delete Value.Id'
  assert.deepEqual(records(build(files)),[[undefined]])
  assert.match(build({...files,'main.ts':'export {Kind} from "./modes"'}),/var Kind = /)
})

test('dynamic reverse keys, optional chains and namespace consumers retain their runtime lookup',()=>{
  const files={
    'modes.ts':'export enum Kind { Id=5, Other=record("init") }',
    'main.ts':'import {Kind} from "./modes";record(Kind.Id)'
  }
  const calls=[]
  Function('record',build(files))(value=>{calls.push(value);return "Id"})
  assert.deepEqual(calls,['init','Other'])
  files['modes.ts']='export enum Kind { Id=5 }'
  files['main.ts']='import {Kind} from "./modes";record(Kind?.Id, Kind[5])'
  assert.deepEqual(records(build(files)),[[5,'Id']])
  files['main.ts']='import * as ns from "./modes"; record(ns); record(ns.Kind.Id)'
  const rows=[]
  Function('record',build(files))(value=>{if(typeof value==='object') value.Kind.Id=12;else rows.push(value)})
  assert.deepEqual(rows,[12])
})

test('cycles and side effects retain module boundaries and evaluation order',()=>{
  const files={
    'modes.ts':'record("before"); export enum State { On=1 } record("after");',
    'main.ts':'import {State} from "./modes"; record(State.On)'
  }
  const code=build(files)
  assert.doesNotMatch(code,/var State = /)
  assert.deepEqual(records(code),[['before'],['after'],[1]])
  files['modes.ts']='import "./read";export enum State { On=1 }'
  files['read.ts']='import {State} from "./modes"; record(State.On)'
  assert.throws(()=>records(build(files)),TypeError)
})

test('non-identifier member comments cannot escape the comment or inject statements',()=>{
  const files={
    'modes.ts':'export enum Tag {"a/*"=1,"*/record(99)/*"=2}',
    'main.ts':'import {Tag} from "./modes";enum Local {"a/*"=3};record(Tag["a/*"],Tag["*/record(99)/*"], Local["a/*"])'
  }
  const code=build(files)
  assert.equal(code,'// main.ts\nrecord(1 /* a/* */, 2, 3 /* a/* */);\n')
  assert.deepEqual(records(code),[[1,2,3]])
})

test('an identifier between brackets is never decoded as a quoted key',()=>{
  const files={
    'mode.ts':'export enum Mode { Id=5, Other=7 }',
    'main.ts':'import {Mode} from "./mode";function read(xIdx){return Mode[xIdx]}record(read("Other"),Mode.Id)'
  }
  assert.deepEqual(records(build(files)),[[7,5]])
})

test('exports and mixed namespace access leave the enum mutable for all readers',()=>{
  const files={
    'mode.ts':'export enum Mode { Id=5 }',
    'main.ts':'import {Mode as M} from "./mode";export {M as publicMode};export function read(){return M.Id}'
  }
  const module=build(files,{format:'cjs'})
  const out={exports:{}}
  Function('module',module)(out)
  out.exports.publicMode.Id=8
  assert.equal(out.exports.read(),8)
})

test('syntax minification uses linked enum strings only as static member names',()=>{
  const files={
    'keys.ts':'export enum Field { Name="name", Other="not a name" }',
    'main.ts':'import {Field} from "./keys";enum Local{Key="size"}record(obj[Field.Name], obj?.[Field.Name], obj?.prop[Local.Key], obj[Field.Other])'
  }
  const code=build(files,{minifySyntax:true})
  assert.equal(code,'// main.ts\nrecord(obj.name, obj?.name, obj?.prop.size, obj["not a name" /* Other */]);\n')
  const events=[]
  Function('record','obj',code)((...args)=>events.push(args),{name:'x',prop:{size:3},'not a name':4})
  assert.deepEqual(events,[['x','x',3,4]])
  files['main.ts']='import {Field} from "./keys"; record(([Field.Name])[0], ({[Field.Name]:42}).name, (3)[Field.Name])'
  assert.deepEqual(records(build(files,{minify:true})),[['name',42,undefined]])
})

test('template folding quotes cooked text, leaves tag arguments and interpolations observable',()=>{
  const files={
    'data.ts':'export enum Data { Label="spring", Amount=3 }',
    'main.ts':'import {Data} from "./data";record(`label=${Data.Label} count=${Data.Amount}`)'
  }
  assert.equal(build(files,{minifySyntax:true}),'// main.ts\nrecord(`label=spring count=3`);\n')
  files['main.ts']='import {Data} from "./data";function tag(raw,x){record(raw.raw[0],x,raw.raw[1])}tag`x${Data.Amount}y`;record(`\$${Data.Label}`)'
  files['data.ts']='export enum Data { Label="{unknown}", Amount=3 }'
  assert.deepEqual(records(build(files,{minify:true})),[['x',3,'y'],['${unknown}']])
})
