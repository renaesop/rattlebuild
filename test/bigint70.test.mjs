import assert from 'node:assert/strict'
import {test} from 'node:test'
import {buildSync} from '../index.mjs'

function bundle(source,minify,extras={}){
  return buildSync({files:{'entry.js':source,...extras},entryPoints:['entry.js'],bundle:true,
    target:'es2015',write:false,format:'iife',minify})
}

test('generated BigInt literals do not call shadowing declarations or lose wide keys',()=>{
  for(const minify of [false,true]){
    const result=bundle([
      'var BigInt = x => "custom" + x',
      'function run(BigInt){const n=0xff_ff_ff_ff_ff_ff_ff_ffn',
      '  const data = {18446744073709551615n: 2}',
      '  const {0xFFFFFFFFFFFFFFFFn: x} = data',
      '  send(n,data[n],x,BigInt)}',
      'run(BigInt(7))'
    ].join('\n'),minify)
    const events=[]
    Function('send',result.outputFiles[0].text)((...values)=>events.push(values))
    assert.deepEqual(events,[[18446744073709551615n,2,2,'custom7']])
    assert.equal(result.warnings.filter(x=>x.id==='bigint').length,1)
  }
})

test('a different module cannot capture the generated BigInt lookup',()=>{
  for(const minify of [false,true]){
    const result=bundle('import {read} from "./read"; const globalThis={BigInt:()=>0}; send(read(9),globalThis.BigInt())',minify,
      {'read.js':'export function read(BigInt){return [44n,BigInt]}'})
    const events=[]
    Function('send',result.outputFiles[0].text)((...values)=>events.push(values))
    assert.deepEqual(events,[[[44n,9],0]])
  }
})

test('ambiguous BigInt fallbacks reject captured globals and dynamic scopes',()=>{
  for(const source of [
    'function f(globalThis,BigInt){return 2n}send(f(1,2))',
    'function f(BigInt){eval("var globalThis={}");return 1n}send(f())',
    'with({BigInt:()=>0})send(1n)'
  ]) assert.throws(()=>bundle(source,false),/BigInt/)
})
