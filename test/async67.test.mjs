import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printBundle,buildSync,transformSync} from '../index.mjs'

const sync=Symbol.dispose||Symbol.for('Symbol.dispose')
const asyncKey=Symbol.asyncDispose||Symbol.for('Symbol.asyncDispose')
const supported={using:false,'async-await':false}
const options=(source,name='entry.js',features=supported)=>({
  files:{[name]:source},entryPoints:[name],bundle:false,write:false,supported:features,
})
const prelink=(...args)=>printBundle(options(...args)).outputFiles[0].text
const execute=source=>Function(transformSync(source,{supported}).code+'\nreturn run')()

test('pre-link resource helpers are external and namespace code executes with linked helpers',()=>{
  const source='namespace Jobs { export let first=read(); using task=open(); export let last=task.id }'
  const text=prelink(source,'jobs.ts')
  assert.match(text,/var _stack = \[\];\s+try \{/)
  assert.match(text,/const task = __using\(_stack, open\(\)\);/)
  assert.match(text,/__callDispose\(_stack, _error, _hasError\);/)
  assert.doesNotMatch(text,/SuppressedError|Symbol\.dispose/)
  const code=buildSync(options(source,'jobs.ts')).outputFiles[0].text
  const log=[]
  const jobs=Function('read','open',code+'\nreturn Jobs')(
    ()=>{log.push(1);return 1},
    ()=>({get id(){log.push(2);return 2},[sync](){log.push(3)}}))
  assert.deepEqual(jobs,{first:1,last:2})
  assert.deepEqual(log,[1,2,3])
})

test('nested registration shares one stack per block and allocates names independently for siblings',()=>{
  const text=prelink('async function run(){using a=open();await using b=start();if(ok){await using c=next()}} function sibling(){using a=open()}')
  assert.match(text,/const a = __using\(_stack2, open\(\)\);/)
  assert.match(text,/const b = __using\(_stack2, start\(\), true\);/)
  assert.match(text,/const c = __using\(_stack, next\(\), true\);/)
  assert.match(text,/_promise2 && \(yield _promise2\);/)
  assert.match(text,/function sibling\(\) \{\s+var _stack = \[\];/)
})

test('iteration registrations keep their own binding, dispose on continue and survive repeated catches',async()=>{
  const source='async function run(rows,save){for(await using row of rows) save(()=>row.id)}'
  const text=prelink(source)
  assert.match(text,/for \(var _row of rows\) \{/)
  assert.match(text,/const row = __using\(_stack, _row, true\);/)
  const run=execute(source)
  const log=[],callbacks=[]
  const row=id=>({id,async [asyncKey](){await 0;log.push(-id)}})
  await run([row(1),row(2)],read=>{log.push(read());callbacks.push(read)})
  assert.deepEqual(log,[1,-1,2,-2])
  assert.deepEqual(callbacks.map(fn=>fn()),[1,2])
  const again=execute('async function run(rows,save){for(const r of rows){try{await using hold=r;if(r.id===1)throw 1;continue}catch(e){save(e)}}}')
  const errors=[]
  await again([row(1),row(2)],e=>errors.push(e))
  assert.deepEqual(errors,[1])
})

test('a failed registration closes earlier resources and preserves a thrown undefined',async()=>{
  const run=execute('async function run(a,b){using x=a;await using y=b}')
  const calls=[]
  const first={[sync](){calls.push('close');throw 'first'}}
  const second={get [asyncKey](){calls.push('get');throw undefined}}
  await assert.rejects(run(first,second),e=>e.name==='SuppressedError'&&e.error==='first'&&'suppressed' in e&&e.suppressed===undefined)
  assert.deepEqual(calls,['get','close'])
})

test('resource registration cannot capture user helper names or remove the loop TDZ',async()=>{
  const run=execute('async function run(__using,__callDispose,_stack,_error){using hold=null;return [__using,__callDispose,_stack,_error]}')
  assert.deepEqual(await run(1,2,3,4),[1,2,3,4])
  const read=execute('async function run(data){for(await using data of data)break}')
  await assert.rejects(read([]),ReferenceError)
})

test('function declarations remain outside the top-level disposal block',()=>{
  const source='"use strict";using r=open();function run(){using r=other()} async function next(){await using t=load()}'
  const text=prelink(source,'entry.js',{using:false})
  assert.match(text,/^"use strict";\nfunction run\(\) \{/)
  assert.match(text,/const r2 = __using\(_stack2, other\(\)\);/)
  assert.match(text,/\nasync function next\(\) \{/)
  assert.match(text,/var _stack = \[\];\s+try \{\s+var r = __using\(_stack, open\(\)\);/)
})

test('a hoisted function reading a resource too early still sees its TDZ',()=>{
  const source='export function get(){return item} export const result=get(); using item=open()'
  const {code}=transformSync(source,{supported:{using:false}})
  assert.match(code,/export function get\(/)
  return assert.rejects(import('data:text/javascript,'+encodeURIComponent(code)),ReferenceError)
})

test('yield* closes a sync delegate missing throw without inspecting the close result',async()=>{
  for(const minify of [false,true]){
    const {code}=transformSync('async function* run(items){yield* items}',{supported:{'async-generator':false},minify})
    const run=Function(code+'\nreturn run')()
    const events=[]
    const items={
      [Symbol.iterator](){return this},
      next(){return {done:false,value:3}},
      return(){
        assert.equal(this,items)
        events.push('closed')
        return {get done(){throw 'read done'},get value(){throw 'read value'}}
      }
    }
    const iterator=run(items)
    assert.deepEqual(await iterator.next(),{done:false,value:3})
    await assert.rejects(iterator.throw('sent'),TypeError)
    assert.deepEqual(events,['closed'])
    assert.deepEqual(await iterator.next(),{done:true,value:undefined})
    items.return=()=>{throw 'cleanup'}
    const failed=run(items)
    await failed.next()
    await assert.rejects(failed.throw(1),e=>e==='cleanup')
  }
})

test('sync delegate method errors reach the surrounding catch after a promise turn',async()=>{
  const source='return async function* run(items,log){try{yield* items}catch(e){log.push(e)}}'
  const run=Function(transformSync(source,{supported:{'async-generator':false}}).code)()
  const input={[Symbol.iterator](){return this},next(){return {value:1}},get throw(){throw 'getter'}}
  const log=[],iterator=run(input,log)
  await iterator.next()
  const failed=iterator.throw(1)
  assert.deepEqual(log,[])
  assert.deepEqual(await failed,{done:true,value:undefined})
  assert.deepEqual(log,['getter'])
})

test('a delegate without return still suspends before the outer finally',async()=>{
  const source='return async function* run(items,log){try{yield* items}finally{log.push("end")}}'
  const run=Function(transformSync(source,{supported:{'async-generator':false}}).code)()
  for(const key of [Symbol.iterator,Symbol.asyncIterator]){
    const input={[key](){return this},next(){return {value:3}}}
    const log=[],iterator=run(input,log)
    await iterator.next()
    const pending=iterator.return(42)
    queueMicrotask(()=>log.push('turn'))
    assert.deepEqual(await pending,{value:42,done:true})
    assert.deepEqual(log,['turn','end'])
  }
})
