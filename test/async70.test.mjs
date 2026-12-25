import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function compile(source,minify=false){
  const {code}=transformSync(source,{target:'es2016',minify})
  assert.doesNotMatch(code,/async\s+function\s*\*/)
  return Function(code)()
}

test('borrowed async generator methods route requests to their actual receiver',async()=>{
  const source=`
    async function* one(){yield 1;yield 2}
    async function* two(events){
      try {yield 10} catch(value) {events.push(value);yield 11}
      finally {events.push('closed')}
    }
    return [one,two]
  `
  for(const minify of [false,true]){
    const [one,two]=compile(source,minify)
    const events=[],a=one(),b=two(events)
    assert.deepEqual(await a.next.call(b),{value:10,done:false})
    assert.deepEqual(await a.throw.call(b,'caught'),{value:11,done:false})
    assert.deepEqual(await a.return.call(b,Promise.resolve(12)),{value:12,done:true})
    assert.deepEqual(await b.next.call(a),{value:1,done:false})
    assert.deepEqual(await b.next(),{value:undefined,done:true})
    assert.deepEqual(events,['caught','closed'])
    for(const invalid of [null,{},Object.create(a),new Proxy(a,{})]){
      for(const method of ['next','throw','return']){
        const pending=a[method].call(invalid,99)
        await assert.rejects(pending,TypeError)
      }
    }
    assert.deepEqual(await a.next(),{value:2,done:false})
  }
})

test('borrowed return and throw wait in the delegate queue and do not affect their source',async()=>{
  const source=`
    async function* run(items,events){
      try {yield* items} finally {events.push("cleanup")}
    }
    return run
  `
  for(const minify of [false,true]){
    const run=compile(source,minify)
    let resolve
    const events=[],pending=new Promise(r=>{resolve=r})
    const other=run([7],[])
    const items={
      [Symbol.asyncIterator](){return this},
      next(){events.push('next');return pending},
      throw(value){events.push(['throw',value]);return {done:false,value:2}},
      return(value){events.push(['return',value]);return {done:true,value:3}}
    }
    const target=run(items,events)
    const first=target.next()
    const queue=Promise.all([first,other.throw.call(target,10),other.return.call(target,11),target.next()])
    assert.deepEqual(events,['next'])
    resolve({done:false,value:1})
    assert.deepEqual(await queue,[
      {done:false,value:1},{done:false,value:2},
      {done:true,value:3},{done:true,value:undefined}
    ])
    assert.deepEqual(events,['next',['throw',10],['return',11],'cleanup'])
    assert.deepEqual(await other.next(),{done:false,value:7})
  }
})

test('generator protocol methods are inherited, shared and non-enumerable',async()=>{
  const run=compile('return async function* run(){yield 4}')
  const a=run(),b=run()
  assert.deepEqual(Reflect.ownKeys(a),[])
  assert.equal(Object.prototype.toString.call(a),'[object AsyncGenerator]')
  assert.equal(a[Symbol.asyncIterator].call(null),null)
  for(const name of ['next','throw','return']){
    assert.equal(a[name],b[name])
    assert.equal(a[name].length,1)
    assert.equal(Object.prototype.propertyIsEnumerable.call(Object.getPrototypeOf(a),name),false)
  }
  assert.deepEqual(await b.next.call(a),{value:4,done:false})
})

test('a borrowed throw closes the sync delegate before rejecting a missing method',async()=>{
  const run=compile('return async function* run(items){yield* items}')
  const events=[]
  const input={
    [Symbol.iterator](){return this},
    next(){return {done:false,value:4}},
    return(){events.push('closed');return {get done(){throw Error('unexpected read')}}}
  }
  const source=run([1]),target=run(input)
  await target.next()
  await assert.rejects(source.throw.call(target,'reason'),TypeError)
  assert.deepEqual(events,['closed'])
  assert.deepEqual(await target.next(),{done:true,value:undefined})
  assert.deepEqual(await source.next(),{done:false,value:1})
})

test('the generator brand cannot be captured by factory locals or parameter bindings',async()=>{
  const source=`
    const WeakMap=null
    async function* run(WeakMap,globalThis){yield [WeakMap,globalThis]}
    return run
  `
  const run=compile(source)
  assert.deepEqual(await run(1,2).next.call(run(3,4)),{value:[3,4],done:false})
  const two=compile('const globalThis = null; return async function* run(WeakMap){yield WeakMap}')
  assert.deepEqual(await two(1).next.call(two(2)),{value:2,done:false})
})

test('rejected borrowed returns resume the matching catch and release the following request',async()=>{
  const run=compile('return async function* run(value){try{yield value}catch(reason){yield reason.message}finally{yield 9}}')
  const first=run(1),second=run(2)
  assert.deepEqual(await second.next(),{value:2,done:false})
  const pending=first.return.call(second,{then(_,reject){reject(Error('stop'))}})
  const queued=second.next()
  assert.deepEqual(await pending,{value:'stop',done:false})
  assert.deepEqual(await queued,{value:9,done:false})
  assert.deepEqual(await second.next(),{value:undefined,done:true})
  assert.deepEqual(await first.next(),{value:1,done:false})
})

test('a module-level WeakMap binding does not supply the generator runtime',async()=>{
  const source='const WeakMap=null; export async function* values(globalThis){yield globalThis}'
  const {code}=transformSync(source,{target:'es2016'})
  const {values}=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.deepEqual(await values(7).next.call(values(8)),{done:false,value:8})
})

test('async super calls preserve a borrowed receiver even when Reflect is a parameter',async()=>{
  const source=`
    class Child extends Parent {
      async run(Reflect,Promise){return super.method?.(await Promise,Reflect)}
    }
    return Child.prototype.run
  `
  const events=[]
  const fn=function(value,extra){events.push([this.id,value,extra]);return value+extra}
  fn.apply=fn.call=null
  class Parent {get method(){events.push(['get',this.id]);return this.fn}}
  for(const minify of [false,true]){
    const run=Function('Parent',transformSync(source,{target:'es2016',minify}).code)(Parent)
    assert.equal(await run.call({id:12,fn},3,Promise.resolve(9)),12)
    assert.equal(await run.call({id:8},1,{then(){throw Error('unexpected await')}}),undefined)
    assert.deepEqual(events.splice(0),[['get',12],[12,9,3],['get',8]])
  }
})

test('local runtime names do not override async generator protocol operations',async()=>{
  const source=`
    const WeakMap=null
    async function* run(items,Promise,Reflect,Symbol){yield* items}
    return run
  `
  for(const minify of [false,true]){
    const run=compile(source,minify)
    const a=run([Promise.resolve(4)])
    assert.equal(a[Symbol.asyncIterator](),a)
    assert.deepEqual(await a.next(),{value:4,done:false})
    await assert.rejects(a.throw('absent'),error=>error==='absent')
    assert.deepEqual(await a.next(),{value:undefined,done:true})
  }
})
