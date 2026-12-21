import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(source,target='es2019')=>transformSync(source,{target}).code
const run=(source,target)=>Function(print(source,target))()

test('optional chain lowering uses a single conditional for an uninterrupted chain',()=>{
  assert.equal(print('record?.a.b()'),'record == null ? void 0 : record.a.b();\n')
  assert.equal(print('delete record?.[key()].id'),'record == null ? true : delete record[key()].id;\n')
  assert.equal(print('(fn?.(a))(b)'),'(fn == null ? void 0 : fn(a))(b);\n')
  assert.equal(print('eval?.(source)'),'eval == null ? void 0 : (0, eval)(source);\n')
})

test('each nontrivial base is evaluated once, including chained getters',()=>{
  assert.equal(print('read()?.value'),'var _a;\n(_a = read()) == null ? void 0 : _a.value;\n')
  assert.equal(print('read() ?? fallback()'),'var _a;\n(_a = read()) != null ? _a : fallback();\n')
  assert.equal(print('target().count ||= n','es2020'),'var _a;\n(_a = target()).count || (_a.count = n);\n')
  const source=`
    let count=0
    const start={get x(){count++;return {get y(){count++;return 40}}}}
    return [start?.x?.y?.toString(), count]
  `
  assert.deepEqual(run(source),['40',2])
})

test('short circuiting keeps operator precedence, indirect calls and grouping boundaries',()=>{
  assert.deepEqual(run('var o={a:2};return [1 + o?.a, (o?.a ?? 1) * 3, o?.a === 2, delete (o?.a), o.a]'),[3,6,true,true,undefined])
  assert.equal(run('const hidden=1; return eval?.("typeof hidden")'),'undefined')
  assert.equal(run('let n=0;try{(null?.(n++))(n++)}catch(e){return n}'),1)
  assert.deepEqual(run('var o={n:2, f(){return this.n}};return [(o?.f)(),(o.f)?.(),o?.f?.()]'),[2,2,2])
})

test('cached assignment references survive receiver reassignment and a reentrant getter',()=>{
  const source=`
    let events=[]
    function assign(obj,v){return obj.n ||= v}
    const inner={n:0}
    let obj={get n(){events.push(assign(inner,4));obj={};return 0},set n(x){events.push(x)}}
    const n=obj.n ||= 5
    return [n, events, inner.n, obj.n]
  `
  assert.deepEqual(run(source,'es2020'),[5,[4,5],4,undefined])
})

test('ES5 computed assignment coerces a key once, supports symbols and preserves prototype keys',()=>{
  const source='var o={},count=0,k={toString:function(){count++;return "x"}},s=Symbol();o[k] ||= 3;o[s] ??= 4;return [o.x,o[s],count]'
  assert.deepEqual(run(source,'es5'),[3,4,1])
})

test('a property obtained through super can be the receiver of a logical assignment',()=>{
  const source='let n=0,o={x:null};class A{get data(){n++;return o}}class B extends A{set(v){return super.data.x ??= v}}return [new B().set(7),o.x,n]'
  assert.deepEqual(run(source),[7,7,1])
})

test('ES5 grouped calls and tags need neither Reflect nor a user method named call or apply',()=>{
  const source='var t={v:7,m:function(s,x){return this.v+x}};t.m.call=0;t.m.apply=0;return [(t?.m)`x${3}`,t.m?.(null,2),(t?.m)(null,4)]'
  const code=print(source,'es5')
  assert.doesNotMatch(code,/=>|\.\.\.|\?\.|Reflect/)
  assert.deepEqual(Function('Reflect',code)(undefined),[10,9,11])
})

test('temporary declarations preserve strict directives, user bindings and anonymous function names',()=>{
  const source=`
    let _a=7
    function get(){return {val:3}}
    function f(){"use strict";return [this,get()?.val,_a,(()=>0)?.name]}
    return f()
  `
  assert.deepEqual(run(source),[undefined,3,7,''])
  for(const expr of ['function(){}','()=>0','class {}']) {
    assert.equal(run('return ('+expr+').name ||= "fresh"'),'fresh')
  }
})

test('overlapping activations of a concise async arrow keep independent assignment references',async()=>{
  const assign=run('return async (o, value) => o.n ??= await value')
  const a={}, b={}
  let release
  const first=assign(a,new Promise(resolve=>{release=resolve}))
  assert.equal(await assign(b,5),5)
  assert.deepEqual([a.n,b.n],[undefined,5])
  release(6)
  assert.equal(await first,6)
  assert.deepEqual([a.n,b.n],[6,5])
})
