import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(files,extra={}){
  return buildSync({files,entryPoints:['app.js'],write:false,metafile:true,bundle:true,format:'cjs',...extra})
}
function load(result){
  const module={exports:{}}
  Function('module','exports',result.outputFiles[0].text)(module,module.exports)
  return module.exports
}

test('dependency metadata follows source order with dependencies before their importer',()=>{
  const {metafile}=bundle({'app.js':'import "./left";import "./right";import "./last"',
    'left.js':'import "./base"','base.js':'console.log(1)','right.js':'import "./base"','last.js':'console.log(2)'})
  assert.deepEqual(Object.keys(metafile.inputs),['base.js','left.js','right.js','last.js','app.js'])
})

test('an import through a star cycle resolves once all modules have been read',()=>{
  const files={
    'app.js':'import {first} from "./all";export const value=first()()===first',
    'all.js':'export * from "./a"',
    'a.js':'import {second} from "./b";export const first=()=>second',
    'b.js':'import {first} from "./all";export const second=()=>first',
  }
  for(const minify of [true,false]){
    const result=bundle(files,{minify})
    assert.equal(load(result).value,true)
    assert.deepEqual(Object.keys(result.metafile.inputs),['b.js','a.js','all.js','app.js'])
  }
  assert.throws(()=>bundle({...files,'a.js':'import {second} from "./b";export const wrong=()=>second'}),/Missing export first/)
})

test('two star paths to one live binding do not conflict, separate locals do',()=>{
  const files={
    'app.js':'import {x,inc} from "./both"; inc(); export const answer=x',
    'both.js':'export * from "./left"; export * from "./right"',
    'left.js':'export {x,inc} from "./state"',
    'right.js':'import {x as local} from "./state"; export {local as x}',
    'state.js':'export let x=41;export function inc(){x++}',
  }
  assert.equal(load(bundle(files)).answer,42)
  const conflict={...files,'right.js':'export const x=42'}
  assert.throws(()=>bundle(conflict),/Ambiguous export x/)
  assert.equal(load(bundle({...conflict,'both.js':files['both.js']+';export {x} from "./left"'})).answer,42)
})

test('star cycles keep live getters without forwarding default or exposing ambiguous names',()=>{
  const files={
    'app.js':'import * as ns from "./a";export const value=[ns.n, Object.keys(ns).sort()]',
    'a.js':'export * from "./b";export * from "./src";export * from "./other"',
    'b.js':'export * from "./a"; export * from "./src"',
    'src.js':'export const n=5, m=1; export default 42',
    'other.js':'export const m=2',
  }
  assert.deepEqual(load(bundle(files)).value,[5,['n']])
  assert.throws(()=>bundle({...files,'app.js':'import {m} from "./b";console.log(m)'}),/Ambiguous export m/)
  assert.throws(()=>bundle({...files,'app.js':'import n from "./a"; console.log(n)'}),/Missing export default/)
  assert.throws(()=>bundle({'app.js':'export {x} from "./b"','b.js':'export {x} from "./app"'}),/Missing export x|Circular re-export/)
})

test('CommonJS direct eval uses the current module and leaves caller bindings untouched',()=>{
  for(const minify of [false,true]){
    const files={
      'app.js':'module.exports=[require("./first"),require("./second"),require("./shadow")]',
      'first.js':'eval("exports.answer = 42")',
      'second.js':'(eval)("module.exports = 7")',
      'shadow.js':'let exports=9;eval("module.exports=exports")',
    }
    assert.deepEqual(load(bundle(files,{minify})),[{answer:42},7,9])
  }
})
