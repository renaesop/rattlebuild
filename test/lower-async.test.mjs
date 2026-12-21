import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transform } from '../index.mjs'

let id=0
const load = code => import('data:text/javascript,'+encodeURIComponent(code)+'#'+id++)
async function lower(input, options = {}) {
  const {code} = await transform(input,{target:'es2015',...options})
  if (!options.target || options.target === 'es2015') assert.doesNotMatch(code,/\b(?:async|await)\b/)
  return load(code)
}

test('ordinary async functions start synchronously and settle after finally',async()=>{
  const input = `
    const log = [];
    async function run(a,b=3) {
      log.push('start');
      try {
        const x=await Promise.resolve(a) + await b*2;
        log.push(x);
        await Promise.reject('failed');
      } catch(e) {
        log.push(e);
        return await await 42;
      } finally {
        log.push(await 'end');
      }
    }
    export const size=run.length;
    export const result=run(4).then(value=>[value,log]);
    log.push('after');
  `
  for (const minify of [true,false]) {
    const mod=await lower(input,{minify})
    assert.equal(mod.size,1)
    assert.deepEqual(await mod.result,[42,['start','after',10,'failed','end']])
  }
})

test('rejection includes parameter initialization, synchronous throws and thenables',async()=>{
  const mod = await lower(`
    const fail=()=>{throw new Error('bad parameter')};
    export async function f({x=fail()}={}){return x}
    export const g=async ({x=fail()}={})=>x;
    export async function h(){throw new Error('body')}
    export async function recover(){
      try{return await {then(ok,fail){fail(41)}}}catch(e){return e+1}
    }
    export async function override(){try{return await 0}finally{throw 42}}
  `)
  await assert.rejects(mod.f(),/bad parameter/)
  await assert.rejects(mod.g(),/bad parameter/)
  await assert.rejects(mod.h(),/body/)
  assert.equal(await mod.recover(),42)
  await assert.rejects(mod.override(),value=>value===42)
  assert.throws(()=>new mod.f(),TypeError)
})

test('methods, nested arrows and function expressions retain their own receivers and arguments',async()=>{
  const input = `
    class C {
      async sum(n,...rest) {
        const inner=async k=>this.value+arguments[0]+await k;
        const other=async function(x){return this.n+arguments[0]+await inner(x)};
        return other.call({n:1},rest[0]);
      }
    }
    const obj={value:10,async ['read'](n) {
      let fn=async (x=arguments[0])=>[this.value,arguments.length,x,await n];
      return fn();
    }};
    const c=new C();c.value=3;
    export const result=Promise.all([c.sum(4,5),obj.read(2,3)]);
  `
  assert.deepEqual(await (await lower(input)).result,[18,[10,2,2,2]])
})

test('ordinary identifiers and nested scopes survive helper injection',async()=>{
  const {code}=await transform(`
    "use strict";
    const __async=40;
    const async=x=>x;
    const obj={async(){return 1}, await:1};
    async function fn(){return await async(__async)+obj.async()+obj.await}
    export const result=fn();
  `,{target:'es2015'})
  assert.match(code,/^"use strict";/)
  assert.equal(await (await load(code)).result,42)
})

test('for await observes iterator identity, sync values and close precedence',async()=>{
  const src=`
    export async function f(abrupt) {
      const log=[];
      const values={
        [Symbol.asyncIterator](){return this},
        next(){return Promise.resolve({done:false,value:Promise.resolve(5)})},
        return(){log.push('close');return Promise.reject('close error')}
      };
      for await(const x of [Promise.resolve(1),2,3]){
        if(x===2)continue;
        log.push(x)
      }
      try{
        for await(const v of values) {
          log.push(v instanceof Promise);
          if(abrupt)throw 'body error';
          break;
        }
      }catch(e){log.push(e)}
      return log
    }
  `
  for(const target of ['es2015','es2017']){
    const mod=await lower(src,{target})
    assert.deepEqual(await mod.f(false),[1,3,true,'close','close error'])
    assert.deepEqual(await mod.f(true),[1,3,true,'close','body error'])
  }
})

test('async generators queue requests, await yielded values and run cleanup',async()=>{
  const src=`
    export const log=[];
    export async function* seq(n) {
      try {
        const x=yield await n;
        yield Promise.resolve(x+1);
        yield Promise.reject('failed');
      }catch(e){yield e}
      finally{log.push(await 42)}
    }
  `
  for(const target of ['es2015','es2017']){
    const mod=await lower(src,{target})
    const it=mod.seq(1)
    assert.equal(it[Symbol.asyncIterator](),it)
    assert.deepEqual(await Promise.all([it.next(),it.next(6),it.next(),it.return(9)]),[
      {done:false,value:1},{done:false,value:7},{done:false,value:'failed'},{done:true,value:9},
    ])
    assert.deepEqual(mod.log,[42])
    assert.deepEqual(await it.next(),{done:true,value:undefined})
  }
})

test('a compound super assignment writes to the derived receiver',async()=>{
  const mod=await lower(`
    class B{get x(){return 41} set x(v){this.saved=v}}
    class D extends B{async run(){super.x += 1}}
    export const d=new D()
  `)
  await mod.d.run()
  assert.equal(mod.d.saved,42)
})

test('unsupported lexical constructs fail instead of emitting unusable output',async()=>{
  for(const input of [
    'class D extends B{async run(){delete super.x}}',
    'async function f(){return eval("1")}',
    'const Promise=1;async function f(){return await 42}',
  ]) await assert.rejects(transform(input,{target:'es2015'}),/lower|support/i)
  const {code}=await transform('async function* f(){yield await 1}',{target:'es2018'})
  assert.match(code,/async function/)
  assert.match(code,/yield\s+await/)
})

test('nested ordinary function defaults get fresh this and arguments',async()=>{
  const mod=await lower(`
    export function f(){
      return (async()=>{
        function g(x=this.value,y=arguments.length){return [x,y]}
        return [g.call({value:42}),new this.C() instanceof this.C]
      })()
    }
  `)
  assert.deepEqual(await mod.f.call({value:1,C:class {}},1,2),[[42,0],true])
})

test('super reads and calls keep the receiver and evaluate arguments after the property',async()=>{
  const mod=await lower(`
    const log=[];
    class Base {
      get plus(){log.push('get');return function(v){log.push(this.x);return this.x+v}}
      get value(){return this.x}
    }
    class Child extends Base {
      async f(){
        const key=async()=>{log.push('key');return 'plus'};
        const arg=async()=>{log.push('arg');return 2};
        const read=async()=>super.value;
        return [super[await key()](await arg()),await read(),log]
      }
    }
    const c=new Child(); c.x=40;
    export const result=c.f()
  `)
  assert.deepEqual(await mod.result,[42,40,['key','get','arg',40]])
})

test('yield delegation forwards next, throw and return to the active iterator',async()=>{
  const mod=await lower(`
    async function* inner(){
      try{const n=yield 2; yield n+1}
      catch(e){yield e}
      return 42
    }
    export async function* outer(){
      yield* [Promise.resolve(1)];
      const value=yield* inner();
      return value
    }
  `)
  const it=mod.outer()
  assert.deepEqual(await it.next(),{done:false,value:1})
  assert.deepEqual(await it.next(),{done:false,value:2})
  assert.deepEqual(await it.next(3),{done:false,value:4})
  assert.deepEqual(await it.throw('error'),{done:false,value:'error'})
  assert.deepEqual(await it.next(),{done:true,value:42})
  const other=mod.outer()
  await other.next()
  await other.next()
  assert.deepEqual(await other.return(Promise.resolve(7)),{done:true,value:7})
})

test('abrupt iterator steps skip closing, but early return waits for it',async()=>{
  const mod=await lower(`
    export async function f(log,abrupt){
      const it={
        [Symbol.asyncIterator](){return this},
        next(){if(abrupt)throw 1;return {value:42,done:false}},
        async return(){log.push(await 2);return {done:true}}
      };
      for await(const x of it) return x
    }
  `)
  const log=[]
  await assert.rejects(mod.f(log,true),e=>e===1)
  assert.deepEqual(log,[])
  assert.equal(await mod.f(log,false),42)
  assert.deepEqual(log,[2])
})

test('await uses promise reactions and ignores an own then on a native promise',async()=>{
  const mod=await lower(`
    export async function run(){
      const p=Promise.resolve(42);
      p.then=()=>{throw Error('wrong callback')};
      return await p;
    }
  `)
  assert.equal(await mod.run(),42)
})

test('a rejected async-from-sync value closes the sync iterator and preserves the rejection',async()=>{
  const mod=await lower(`
    export async function f(log){
      function* sync(){
        try{yield Promise.reject('bad')}
        finally{log.push('closed');throw 'cleanup'}
      }
      for await(const item of sync())log.push(item)
    }
  `)
  const log=[]
  await assert.rejects(mod.f(log),error=>error==='bad')
  assert.deepEqual(log,['closed'])
})

test('expression-bodied async arrows are independent of module await',async()=>{
  const mod=await lower(`
    const __rarun=41;
    export const add=async x=>await x+__rarun;
    export const id=async x=>{return await x};
  `)
  assert.equal(await mod.add(1),42)
  assert.equal(await mod.id(42),42)
})

test('queued requests on a finished generator drain in order without growing the call stack',async()=>{
  const mod=await lower('export async function* once(){yield 42}')
  const it=mod.once(), first=it.next()
  const pending=Array.from({length:3000},()=>it.next())
  assert.deepEqual(await first,{done:false,value:42})
  const rest=await Promise.all(pending)
  assert.equal(rest.length,3000)
  assert.ok(rest.every(r=>r.done&&r.value===undefined))
})

test('async arrows capture only the lexical bindings they use',async()=>{
  const {code}=await transform(`
    class X{f=async x=>x}
    function C(){this.f=async()=>new.target===C}
    return Promise.all([new X().f(42),new C().f()])
  `,{supported:{'async-await':false}})
  assert.doesNotMatch(code,/\barguments\b/)
  assert.deepEqual(await Function(code)(),[42,true])
  const mod=await lower('export const read=async obj=>obj.new.target')
  assert.equal(await mod.read({new:{target:42}}),42)
})
