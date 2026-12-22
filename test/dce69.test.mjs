import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'
const code=(source,options={})=>transformSync(source,{minifySyntax:true,...options}).code
const shake=source=>code(source,{treeShaking:true})

test('compact ASI after directives keeps the strict prologue and evaluates reads in order',()=>{
  const output=code('"use strict"\n"custom"\nfirst\nsecond',{minifyWhitespace:true})
  assert.equal(output,'"use strict";"custom";first,second;\n')
  assert.throws(()=>Function(output)(),/first is not defined/)
  assert.throws(()=>Function('first',output)(1),/second is not defined/)
  assert.equal(Function('first','second',output+'return this')(1,2),undefined)
})

test('empty arrow calls evaluate arguments and never erase parameter initialization or spread effects',()=>{
  const output=shake('var local; (()=>{})(read); (x=>{})(local); (()=>{ /* @__PURE__ */ gone() })();')
  assert.equal(output,'read;\n')
  assert.throws(Function(output),ReferenceError)
  const events=[]
  const effects=shake('((x=record(1))=>{})(); (({y})=>{})(input); (()=>{})(...items);')
  const input={get y(){events.push(2)}}
  const items={*[Symbol.iterator](){events.push(3);yield 0}}
  Function('record','input','items',effects)(x=>events.push(x),input,items)
  assert.deepEqual(events,[1,2,3])
  assert.throws(()=>Function('input',shake('(([x])=>{})(input)'))(null),TypeError)
})

test('tree shaking discards unused constant arrow results but retains called or effectful initializers',()=>{
  const source='var unused=(()=>1)(); var value=((x,y)=>2)(); var side=(()=>effect())(); record(value)'
  const output=shake(source)
  assert.doesNotMatch(output,/unused/)
  assert.match(output,/\/\* @__PURE__ \*\/ \(\(x, y\) => 2\)\(\)/)
  const events=[]
  Function('effect','record',output)(()=>events.push('effect'),x=>events.push(x))
  assert.deepEqual(events,['effect',2])
  const used=shake('var f=/* @__PURE__ */ (()=>make())(); f()')
  assert.match(used,/var f = make\(\);/)
  Function('make',used)(()=>()=>events.push(3))
  assert.deepEqual(events,['effect',2,3])
  assert.throws(()=>Function('f',shake('var x=(()=>f())()'))(()=>{throw Error('stop')}),/stop/)
})

test('constant arguments retain direct eval bindings and respect shadowing and TDZ',()=>{
  const source='const x=1; record(x,eval("x"))'
  const output=code(source)
  assert.equal(output,'const x = 1;\nrecord(1, eval("x"));\n')
  const entries=[]
  Function('record',output)((...args)=>entries.push(args))
  for (const input of [
    'const x=1; function f(x){record(x,x)} f(2)',
    'const x=1; (function(){eval("var x=3"); record(x,x)})()',
    'function f(){const x=4; record(x,eval("x"))} f()',
  ]) Function('record',code(input))((...args)=>entries.push(args))
  assert.deepEqual(entries,[[1,1],[2,2],[3,3],[4,4]])
  for (const input of ['f(); const x=1; function f(){return x}', 'const x=y;const y=1;record(x,y)', 'typeof x; const x=1'])
    assert.throws(()=>Function('record',code(input))(()=>{}),ReferenceError)
})

test('constant inlining respects mutable references, assignment targets and shorthand properties',()=>{
  const entries=[]
  for(const input of [
    'const x=2; try{[x]=[3]}catch(e){record(e.name)}',
    'const x=2; try{x++}catch(e){record(e.name)}',
  ]) assert.throws(()=>code(input),/Cannot assign to "x" because it is a constant/)
  for(const input of [
    'const x=2; record({x})',
    'const x=read(); try{[x]=[3]}catch(e){record(e.name)}',
    'const x=read(); try{x++}catch(e){record(e.name)}',
  ]) Function('record','read',code(input))(x=>entries.push(x),()=>2)
  assert.deepEqual(entries,[{x:2},'TypeError','TypeError'])
})

test('constant namespace argument reads retain exports and respect writes and later closures',()=>{
  const ts=source=>code(source,{loader:'ts'})
  const output=ts('namespace Block { const a=1; export const b=2; save(a,b,b) }')
  assert.equal(output,'var Block;\n((Block2) => (Block2.b = 2, save(1, 2, 2)))(Block ||= {});\n')
  const events=[]
  assert.equal(Function('save',output+'return Block.b')((...args)=>events.push(args)),2)
  for (const source of [
    'namespace N{ export const k=3; save(k,eval("k")) }',
    'namespace N{ export const k=3; save(change(),k) }',
    'namespace N{ export const k=3; save(()=>k) }',
  ]) {
    const text=ts(source)
    if(source.includes('eval')) assert.throws(()=>Function('save',text)(()=>{}),ReferenceError)
    else if(source.includes('change')) Function('save','function change(){ N.k=5;return 4 }'+text)((...args)=>events.push(args))
    else Function('save',text+'N.k=7')(fn=>events.push(fn))
  }
  assert.deepEqual(events.slice(0,2),[[1,2,2],[4,5]])
  assert.equal(events[2](),7)
})

test('a direct eval can introduce a binding in the function that calls it',()=>{
  const output=code('const x=false; (function(){eval("var x=true")\nrecord(x)})()')
  assert.match(output,/eval\("var x=true"\), record\(x\)/)
  const seen=[]
  Function('record',output)(x=>seen.push(x))
  assert.deepEqual(seen,[true])
})

test('ignoring pure comments restores effects and abrupt argument evaluation stops the invocation',()=>{
  const source='(() => { /* @__PURE__ */ effect() })(); var unused=/* @__PURE__ */ (()=>effect())()'
  assert.equal(shake(source),'')
  const seen=[]
  Function('effect',code(source,{treeShaking:true,ignoreAnnotations:true}))(()=>seen.push('effect'))
  const output=shake('((x,y)=>0)(first(), ...values, last());')
  const values={*[Symbol.iterator](){seen.push('next');throw Error('fail')}}
  assert.throws(()=>Function('first','values','last',output)(()=>seen.push('first'),values,()=>seen.push('last')),/fail/)
  assert.deepEqual(seen,['effect','effect','first','next'])
})

test('constant propagation respects switch entry, local undefined and dynamic name resolution',()=>{
  const seen=[]
  const branch=code('switch(k){case 0:const x=1;case 1:record(x)}')
  const run=Function('k','record',branch)
  run(0,x=>seen.push(x))
  assert.throws(()=>run(1,x=>seen.push(x)),ReferenceError)
  for(const source of [
    'const undefined=2; const x=undefined; record(x)',
    'const x=1; with({x:3}) record(x)',
    'const x=1; try{throw 4}catch(x){record(x)}',
  ]) Function('record',code(source))(x=>seen.push(x))
  assert.deepEqual(seen,[1,2,3,4])
})
