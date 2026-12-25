import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {buildSync,printBundle} from '../index.mjs'

function compile(files,options={},build=buildSync) {
  return build({files,entryPoints:['main.js'],format:'esm',write:false,bundle:true,...options}).outputFiles[0].text
}

const files={
  'main.js':'import "./before";import "./stop";import "./after";import "./stop";note("main")',
  'before.js':'note("before")',
  'stop.js':'note("stop"); return; note("unreachable")',
  'after.js':'note("after")',
}

test('a top-level return ends only its own script, in import order and exactly once',()=>{
  for(const options of [{},{treeShaking:false}]) {
    const order=[]
    runInNewContext(compile(files,options),{note:item=>order.push(item)})
    assert.deepEqual(order,['before','stop','after','main'])
  }
  const text=compile(files,{},printBundle)
  assert.equal(text.match(/__commonJS\(/g)?.length,1)
  assert.match(text,/note\("before"\);\s+\/\/ main\.js\nvar import_stop = __toESM\(require_stop\(\)\);\s+\/\/ after\.js\nnote\("after"\);/)
})

test('a failing CommonJS dependency stops later side effects',()=>{
  const order=[]
  const failure=new Error('load failed')
  const code=compile({...files,'stop.js':'note("stop"); if (failure) throw failure; return'})
  assert.throws(()=>runInNewContext(code,{failure,note:item=>order.push(item)}),e=>e===failure)
  assert.deepEqual(order,['before','stop'])
})

test('nested imports preserve receiver bindings and isolate names when shaking unused typeof tests',()=>{
  const graph={
    'main.js':'import "./left";import "./inner";import "./right";note(flag)',
    'left.js':'let flag="left";note(flag)',
    'inner.js':'import "./early"; import "./last";note("nested")',
    'early.js':'note(this===exports);return',
    'last.js':'typeof watched == "null"; note("last")',
    'right.js':'let flag="right";note(flag)',
  }
  for(const treeShaking of [true,false]) {
    const order=[]
    const code=compile(graph,{treeShaking})
    runInNewContext(code,{note:item=>order.push(item),flag:'outer',get watched(){order.push('read');return 42}})
    assert.deepEqual(order,['left',true,...treeShaking?[]:['read'],'last','nested','right','outer'])
  }
})

test('bare script shaking retains observable class initialization and accepts an explicit opt-out',()=>{
  const graph={...files,
    'before.js':'class Unused { get field(){ return this } } note("before")',
    'after.js':'class Kept extends base() { static { note("after") } }',
  }
  for(const treeShaking of [true,false]) {
    const code=compile(graph,{treeShaking})
    assert.equal(code.includes('Unused'),!treeShaking)
    const order=[]
    runInNewContext(code,{note:item=>order.push(item),base:()=>{order.push('base');return class {}}})
    assert.deepEqual(order,['before','stop','base','after','main'])
  }
})

test('the first bare import controls initialization even if a later import reads the export',()=>{
  const graph={...files,
    'main.js':'import "./stop";import "./after";import value from "./stop";note(value)',
    'stop.js':'module.exports=7;note("stop");return',
  }
  const order=[]
  runInNewContext(compile(graph),{note:item=>order.push(item)})
  assert.deepEqual(order,['stop','after',7])
})

test('a local require stays at its call site while a sibling static import runs in graph order',()=>{
  const graph={...files,
    'before.js':'note("before");note(require("./value"))',
    'value.js':'note("load");module.exports=8',
  }
  const order=[]
  runInNewContext(compile(graph),{note:item=>order.push(item)})
  assert.deepEqual(order,['before','load',8,'stop','after','main'])
})
