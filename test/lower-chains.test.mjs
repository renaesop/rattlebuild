import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const print=(s,target='es2019')=>transformSync(s,{target}).code
const run=(s,target)=>Function(print(s,target))()

test('unused chains on known nullish bases never evaluate their keys or arguments',()=>{
  for(const target of ['es2019','es2020'])for(const src of ['null?.x','undefined?.[throwing()]','null?.(call())']){
    assert.equal(print(src,target),'')
  }
  assert.equal(print('delete null?.[key()]'),'')
  const src=`
    function read(undefined){return undefined?.x}
    const events=[];
    function get(){events.push('key');return 'x'}
    if(true)null?.[get()];else events.push('else');
    return [read({x:42}),null?.[get()],delete undefined?.x,events]
  `
  assert.deepEqual(run(src),[42,undefined,true,[]])
})

test('folding a comma base retains only the prefix effects when the value is discarded',async()=>{
  for(const target of ['es2019','es2020']){
    const {code}=await printParsed('(first(), null)?.[bad()]; out=(second(),void 0)?.(bad())',{target,minifySyntax:true})
    assert.equal(code,'first(), out = (second(), void 0);\n')
  }
  assert.deepEqual(run('let n=0; return [(n++,null)?.[n++],delete (n++,null)?.x,n]'),[undefined,true,2])
  assert.equal(run('let n=0;try{(null?.f)(n++)}catch(e){return n}'),1)
})

test('grouped optional tags preserve the template identity, receiver and interpolation order',()=>{
  const code='const events=[];let previous;function tag(t,x){events.push(this.n,t===previous,x);previous=t};tag.call=0;'+
    'const obj={n:42,get tag(){events.push("get");return tag}};'+
    'function render(base,v){(base?.tag)\x60test\x24{(events.push("value"),v)}\x60}'+
    'render(obj,1);render(obj,2);try{render(null,3)}catch(e){events.push(e.name)}return events'
  assert.deepEqual(run(code),['get','value',42,false,1,'get','value',42,true,2,'value','TypeError'])
})

test('property names and nested async or generator bodies do not suspend the optional chain',async()=>{
  assert.deepEqual(run('const a={yield:1,await:2,eval:3}; return [a?.yield,a?.await,a?.eval]'),[1,2,3])
  const f=run('const api={call(f){return f()}};return api?.call(async()=>await 42)')
  assert.equal(await f,42)
})

test('the suspended key stays in its original function and is skipped on the null path',async()=>{
  const f=run('return async function(a,key){return a?.[await key()]}')
  let n=0
  const key=async()=>{n++;return 'x'}
  assert.equal(await f(null,key),undefined)
  assert.equal(await f({x:42},key),42)
  assert.equal(n,1)
})

test('removing a nullish prefix cannot orphan commas or introduce directives',()=>{
  assert.equal(run('let n=0;null?.x,n++;return n'),1)
  assert.equal(run('null?.x;"use strict";return this===undefined'),false)
  assert.equal(run('let n=0;({x:n++},null)?.[n++];return n'),1)
})

test('suspended optional method arguments retain the receiver before the getter or argument mutates it',async()=>{
  const f=run(`return async function(run){
    const seen=[];
    let obj={n:40,get method(){seen.push('read');obj=null;return function(x){return this.n+x}}};
    const value=obj.method?.(await run());
    return [value,seen,await (obj?.missing ?? await run())];
  }`)
  assert.deepEqual(await f(async()=>2),[42,['read'],2])
})
