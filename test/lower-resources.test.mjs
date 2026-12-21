import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(s,opts={})=>transformSync(s,{supported:{using:false},...opts}).code
const run=(body,opts={})=>Function(lower(body,opts))()
const cleanup=Symbol.dispose || Symbol.for('Symbol.dispose')
const asyncCleanup=Symbol.asyncDispose || Symbol.for('Symbol.asyncDispose')

test('resources register once, capture the method before mutation and unwind on return',()=>{
  for (const minify of [false,true]) {
    const events=[]
    function item(n){
      function close(){events.push('end'+this.n)}
      close.call=null
      return {n,get [cleanup](){events.push('open'+n);return close}}
    }
    const f=run('return function(items){"use strict";using a=items[0],b=items[1];using skip=null;delete b[Symbol.dispose];return this===undefined && a.n+b.n}',{minify})
    assert.equal(f([item(20),item(22)]),42)
    assert.deepEqual(events,['open20','open22','end22','end20'])
    events.length=0
    assert.throws(()=>f([item(1),4]),TypeError)
    assert.deepEqual(events,['open1','end1'])
  }
})

test('disposal failure preserves prior completion, including thrown undefined',()=>{
  const f=run('return function(a,b){using x=a;using y=b;throw undefined}')
  const one={[cleanup](){throw 1}}
  const two={[cleanup](){throw 2}}
  assert.throws(()=>f(one,two),err=>{
    assert.equal(err.name,'SuppressedError')
    assert.equal(err.error,1)
    assert.equal(err.suppressed.error,2)
    assert.equal(err.suppressed.suppressed,undefined)
    assert.equal(Object.prototype.propertyIsEnumerable.call(err,'error'),false)
    return true
  })
  assert.throws(()=>f(null,{}),TypeError)
  assert.throws(()=>f(null,{[cleanup]:0}),TypeError)
})

test('await using skips returned thenables from sync fallback and awaits async disposal',async()=>{
  for(const target of ['es2019','es2015']){
    const events=[]
    const f=run('return async function(a,b){await using one=a,two=b;return 42}',{target})
    const a={async [asyncCleanup](){events.push('start');await 0;events.push('done')},[cleanup](){events.push('wrong')}}
    const b={[cleanup](){events.push('sync');return {then(){events.push('wrong')}}}}
    const result=f(a,b)
    events.push('outside')
    assert.equal(await result,42)
    assert.deepEqual(events,['sync','outside','start','done'])
    await assert.rejects(f(a,{[asyncCleanup]:1}),TypeError)
    const rejected={async [asyncCleanup](){throw new Error('release')}}
    await assert.rejects(f(null,rejected),/release/)
  }
})

test('async fallback throws on a later tick and a null resource schedules an await before sync disposal',async()=>{
  const work=run('return async function(a,log){try{await using x=a}catch(e){log.push(e)}}')
  const log=[]
  const first=Promise.resolve().then(()=>log.push('tick'))
  await work({[cleanup](){log.push('dispose');throw 'error'}},log)
  await first
  assert.deepEqual(log,['dispose','tick','error'])
  const other=run('return async function(a){using y=a;await using x=null}')
  const pending=other({[cleanup](){log.push('end')}})
  assert.deepEqual(log,['dispose','tick','error'])
  await pending
  assert.equal(log.at(-1),'end')
})

test('for-of owns a separate stack per iteration and closes before iterator return',async()=>{
  const items=events=>[1,2,3].map(n=>({n,[cleanup](){events.push(-n)}}))
  const loop='outer:for(using x of xs){events.push(x.n);if(x.n===1)continue outer;break outer}'
  const f=run('return function(xs,events){'+loop+'}')
  const events=[]
  function* gen(){try{yield* items(events)}finally{events.push('close')}}
  f(gen(),events)
  assert.deepEqual(events,[1,-1,2,-2,'close'])
  for(const head of ['for(await using x of xs)','for await(using x of xs)','for await(await using x of xs)']){
    for(const opts of [{target:'es2017'},{supported:{'async-await':false,using:false}}]){
      const visit=run('return async function(xs,events){'+head+'events.push(x.n)}',opts)
      events.length=0
      await visit(items(events),events)
      assert.deepEqual(events,[1,-1,2,-2,3,-3])
    }
  }
})

test('ordinary loop resources live until the whole loop exits and names are hygienic',()=>{
  const log=[]
  const f=run('return function(a,log){let __rbUsing=0;again:for(using x=a;__rbUsing<2;__rbUsing++){log.push(x.n);continue again}log.push("after")}')
  f({n:42,[cleanup](){log.push('end')}},log)
  assert.deepEqual(log,[42,42,'end','after'])
  assert.equal(run('using x=null;{using y=undefined}return 42'),42)
  assert.match(transformSync('using x=y').code,/^using x = y;/)
  assert.throws(()=>lower('function f(){await using a=b}'),SyntaxError)
})

test('resource helpers avoid user names without copying long identifier suffixes',()=>{
  const name='__rbUsing'+'a'.repeat(1000)
  const code=lower('let '+name+'=1;let __rbUsing0_=41;using x=null;return '+name+'+__rbUsing0_')
  assert.ok(code.length<8000)
  assert.equal(Function(code)(),42)
})

test('coincident loop and block boundaries unwind the innermost resources first',()=>{
  for(const minify of [false,true]){
    const log=[]
    const make=n=>({[cleanup](){log.push(n)}})
    const nested=run('return function(make){outer:for(using x of [make(1)]) for(using y=make(2);true;) break outer}',{minify})
    nested(make)
    assert.deepEqual(log,[2,1])
    log.length=0
    const first=run('return function(make){for(using x=make(1);true;)break;using y=make(2);throw 3}',{minify})
    assert.throws(()=>first(make),e=>e===3)
    assert.deepEqual(log,[1,2])
  }
})

test('case clauses require a block for resource declarations',()=>{
  for (const source of [
    'switch(k){case 1:using x=make();break}',
    'async function f(k){switch(k){default:await using x=make()}}'
  ]) {
    assert.throws(()=>lower(source),SyntaxError)
    assert.throws(()=>transformSync(source),SyntaxError)
  }
  const events=[]
  run('return function(a,events){switch(1){case 1:{using x=a}break}events.push(2)}')({[cleanup](){events.push(1)}},events)
  assert.deepEqual(events,[1,2])
})

test('resource registration preserves inferred names, explicit names and the uninitialized binding',()=>{
  for(const target of ['es2019','esnext']){
    const opts={target}
    const code='using F=(class{static seen=this.name;static [Symbol.dispose](){}}),G=class H{static [Symbol.dispose](){}};return [F.name,F.seen,G.name]'
    assert.deepEqual(run(code,opts),['F','F','H'])
    assert.throws(()=>run('using x={get [Symbol.dispose](){return x.close}}',opts),ReferenceError)
  }
})

test('shadowed built-ins cannot hide resource registration or replace the original exception',()=>{
  const log=[]
  const f=Function('a',lower('using x=a;var Reflect=null,Symbol=null,Error=null;throw 0'))
  assert.throws(()=>f({[cleanup](){log.push(1)}}),e=>e===0)
  assert.deepEqual(log,[1])
})
