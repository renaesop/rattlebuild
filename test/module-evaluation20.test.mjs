import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(entry,files,options) {
  const code=buildSync({bundle:true,files:{'app.js':entry,...files},entryPoints:['app.js'],write:false,format:'cjs',...options}).outputFiles[0].text
  const mod={exports:{}}
  Function('module','exports',code)(mod,mod.exports)
  return mod.exports
}

for(const minify of [false,true]){
  test('dynamic imports and require share a failed ES module evaluation, minify '+minify,async()=>{
    const api=bundle('export const read=()=>import("./bad");export const get=()=>require("./bad");export {attempts} from "./state"',{
      'bad.js':'import {attempts} from "./state";export const n=attempts.push(1);throw new Error("stop")',
      'state.js':'export const attempts=[]',
    },{minify})
    const [a,b]=await Promise.allSettled([api.read(),api.read()])
    assert.equal(a.status,'rejected')
    assert.equal(a.reason.message,'stop')
    assert.equal(b.status,'rejected')
    assert.equal(b.reason,a.reason)
    await assert.rejects(api.read(),e=>e===a.reason)
    assert.throws(api.get,e=>e===a.reason)
    assert.deepEqual(api.attempts,[1])
  })

  test('importers remember dependency errors including undefined, minify '+minify,async()=>{
    const api=bundle('export const read=()=>import("./top");export {attempts} from "./state"',{
      'top.js':'import "./first";import "./bad";export const value=0',
      'first.js':'import {attempts} from "./state";attempts.push("ok")',
      'bad.js':'import {attempts} from "./state";export let x;attempts.push("bad");throw undefined',
      'state.js':'export const attempts=[]',
    },{minify})
    for(let i=0;i<2;i++) assert.deepEqual(await Promise.allSettled([api.read()]),[{status:'rejected',reason:undefined}])
    assert.deepEqual(api.attempts,['ok','bad'])
  })

  test('failed CommonJS require discards partial exports and permits a retry, minify '+minify,()=>{
    const api=bundle('module.exports=()=>require("./retry.cjs")',{
      'retry.cjs':'const s=require("./state");if(!s.n++){exports.partial=true;throw new Error("retry")}exports.n=s.n',
      'state.js':'module.exports={n:0}',
    },{minify})
    assert.throws(api,/retry/)
    const next=api()
    assert.deepEqual(next,{n:2})
    assert.equal(api(),next)
  })
}
