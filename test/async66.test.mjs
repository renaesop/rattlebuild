import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printBundle, transformSync} from '../index.mjs'

function print(source,target) {
  return printBundle({files:{'app.js':source},entryPoints:['app.js'],bundle:false,write:false,target}).outputFiles[0].text
}

for(const target of ['es2015','es2017']) {
  const code=source=>transformSync(source,{target}).code
  const compile=source=>Function(code(source)+'\nreturn run')()

  test('pre-link iterator helper and labelled control flow '+target,()=>{
    const text=print('async function run(input){read: for await(const row of input) break read}',target)
    assert.match(text,/read: for \(var iter = __forAwait\(input\), more, temp, error;/)
    assert.match(text,/const row = temp\.value;\s+break read;/)
    assert.match(text,/catch \(temp\) \{\s+error = \[temp\];/)
    assert.doesNotMatch(text,/Symbol\.asyncIterator/)
    assert.match(text,target==='es2015'?/yield temp\.call\(iter\)/:/await temp\.call\(iter\)/)
  })

  test('iterator value access precedes assignment and closing '+target,async()=>{
    const run=compile('async function run(input, sink){for await(sink.item of input) break}')
    const log=[]
    const input={
      [Symbol.asyncIterator](){return this},
      next(){return {get value(){log.push('read');throw 'getter'}}},
      return(){log.push('close');throw 'close'}
    }
    const sink={set item(value){log.push(value);throw 'write'}}
    await assert.rejects(run(input,sink),e=>e==='getter')
    assert.deepEqual(log,['read'])
    input.next=()=>({value:7})
    await assert.rejects(run(input,sink),e=>e==='write')
    assert.deepEqual(log,['read',7,'close'])
    const stop=compile('async function run(input){stop:for await(let row of input)break stop}')
    await assert.rejects(stop(input),e=>e==='close')
    input.return=()=>0
    await assert.rejects(stop(input),TypeError)
  })

  test('loop bindings preserve lexical lookup, TDZ and fresh captures '+target,async()=>{
    const tdz=compile('async function run(data){for await(const data of data) break}')
    await assert.rejects(tdz([1]),ReferenceError)
    const values=[]
    const run=compile('async function run(data, iter, more, error, temp){for await(const row of data) iter(()=>[row, more, error, temp])}')
    await run([1,2],fn=>values.push(fn),3,4,5)
    assert.deepEqual(values.map(fn=>fn()),[[1,3,4,5],[2,3,4,5]])
  })
}

test('a free identifier keeps its spelling when an iteration binding has the same name',async()=>{
  const source='async function run(data,record){for await(let row of data) record(row,row2)} look(row)'
  const text=print(source,'es2017')
  assert.match(text,/let row3 = temp\.value;\s+record\(row3, row2\);/)
  assert.match(text,/look\(row\);/)
  const values=[]
  const {code}=transformSync(source,{target:'es2015',minify:true})
  const run=Function('row','row2','look',code+'\nreturn run')('outside','reserved',x=>values.push(x))
  await run([1,2],(...args)=>values.push(args))
  assert.deepEqual(values,['outside',[1,'reserved'],[2,'reserved']])
})

test('continue resets close eligibility before advancing and preserves a thrown undefined',async()=>{
  const {code}=transformSync('async function run(input){next:for await(let n of input)continue next}',{target:'es2017'})
  const run=Function(code+'\nreturn run')()
  let calls=0,closed=0
  const input={
    [Symbol.asyncIterator](){return this},
    next(){if(calls++)throw undefined;return {value:1}},
    return(){closed++;return {}}
  }
  await assert.rejects(run(input),error=>error===undefined)
  assert.equal(calls,2)
  assert.equal(closed,0)
})

test('a returned async arrow keeps the outer receiver and arguments',async()=>{
  const source='function outer(){return async value=>{await value;return [this,arguments]}}'
  assert.match(print(source,'es2016'),/var _arguments = arguments;\s+return \(value\) => __async\(this, null,/)
  const outer=Function(transformSync(source,{target:'es2016'}).code+'\nreturn outer')()
  const receiver={}
  const callback=outer.call(receiver,'outside')
  const [self,args]=await callback.call({},'inside')
  assert.equal(self,receiver)
  assert.deepEqual([...args],['outside'])
  await assert.rejects(callback(Promise.reject('bad')),e=>e==='bad')
})

test('constructor groups are removed only for complete class expressions',()=>{
  assert.match(print('new (class Child extends class {} {})()','es2016'),/new class Child extends class/)
  const source='new (class {} || Other)()'
  assert.match(print(source,'es2016'),/new \(class/)
})

test('a returned arrow can read a parameter that shadows the outer arguments',async()=>{
  const source='function outer(arguments){return async n=>{await n;return arguments}}'
  const outer=Function(transformSync(source,{target:'es2016'}).code+'\nreturn outer')()
  assert.equal(await outer(42)(1),42)
})
