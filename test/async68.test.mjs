import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

const generator={'async-generator':false}
const iteration={'for-await':false}
const asyncKey=Symbol.asyncDispose||Symbol.for('Symbol.asyncDispose')
const settings=(source,supported)=>({files:{'entry.js':source},entryPoints:['entry.js'],bundle:false,write:false,supported})
const print=(source,supported=generator)=>printBundle(settings(source,supported)).outputFiles[0].text
const lower=(source,supported,target)=>transformSync(source,{supported,target}).code
const collect=async values=>{const out=[];for await(const value of values)out.push(value);return out}
const source=`
  async function* stream(input){for await(const item of input)yield item}
  async function read(input){const out=[];for await(const item of input)out.push(item);return out}
`

for(const [supported,nativeGenerator,nativeLoop] of [
  [generator,false,true],
  [iteration,true,false],
  [{...generator,...iteration},false,false],
  [{'async-generator':true,'for-await':true},true,true],
]){
  test('async generator and loop support are independent '+JSON.stringify(supported),async()=>{
    for(const target of [undefined,'es2017']){
      const options=target===undefined?supported:{'async-generator':nativeGenerator,'for-await':nativeLoop}
      const code=lower(source,options,target)
      assert.equal(/async function\* stream/.test(code),nativeGenerator)
      assert.equal(/for await \(const item of input\)/.test(code),nativeLoop)
      const [stream,read]=Function(code+'\nreturn [stream,read]')()
      assert.deepEqual(await collect(stream([Promise.resolve(1),2])),[1,2])
      assert.deepEqual(await read([Promise.resolve(3),4]),[3,4])
    }
  })
}

test('pre-link generator operations use separate helpers for suspension and delegation',()=>{
  const text=print('async function* flow(){yield;yield 5;yield* items;const v=await task();yield v}')
  assert.match(text,/return __asyncGenerator\(this, null, function\* \(\) \{/)
  assert.match(text,/yield;\s+yield 5;\s+yield\* __yieldStar\(items\);/)
  assert.match(text,/yield new __await\(task\(\)\)/)
  assert.doesNotMatch(text,/function __asyncGenerator|Promise\.prototype\.then/)
})

test('a lowered generator preserves the arguments object and the receiver',async()=>{
  const src='async function* flow(){yield this.id;yield arguments[0];yield* [await arguments[1]]}'
  assert.match(print(src),/__asyncGenerator\(this, arguments,/)
  const code=buildSync(settings(src,generator)).outputFiles[0].text
  const flow=Function(code+'\nreturn flow')()
  assert.deepEqual(await collect(flow.call({id:4},5,Promise.resolve(6))),[4,5,6])
})

test('a rejected resource disposal wins over iterator close and retains the body error',async()=>{
  const src='async function* run(rows){for await(await using item of rows){yield item.id;throw "body"}}'
  for(const supported of [generator,{...iteration,using:false}]){
    const code=lower(src,supported)
    const run=Function(code+'\nreturn run')()
    const log=[]
    const input={
      [Symbol.asyncIterator](){return this},
      next(){return {value:{id:7,async [asyncKey](){log.push('dispose');throw 'release'}}}},
      return(){log.push('close');throw 'iterator'}
    }
    const values=run(input)
    assert.deepEqual(await values.next(),{value:7,done:false})
    await assert.rejects(values.next(),e=>e.name==='SuppressedError'&&e.error==='release'&&e.suppressed==='body')
    assert.deepEqual(log,['dispose','close'])
  }
})

test('task lowering always removes await loops from synchronous generator bodies',async()=>{
  const src='async function run(input){for await(await using value of input)return value.id}'
  const code=lower(src,{...generator,'async-await':false,'for-await':true})
  assert.doesNotMatch(code,/for await|await using/)
  const run=Function(code+'\nreturn run')()
  const log=[]
  assert.equal(await run([{id:8,[asyncKey](){log.push('done')}}]),8)
  assert.deepEqual(log,['done'])
})

test('generator loop state is local to each iteration statement',()=>{
  const text=print('async function* flow(a,b){for await(let v of a)yield v;for await(const t of b)yield t}')
  assert.match(text,/__asyncGenerator\(this, arguments, function\* \(a, b\)/)
  assert.match(text,/var iter = __forAwait\(a\), more, temp, error;/)
  assert.match(text,/var iter2 = __forAwait\(b\), more2, temp2, error2;/)
  assert.match(text,/yield new __await\(iter2\.next\(\)\)/)
  assert.match(text,/yield new __await\(temp2\.call\(iter2\)\)/)
})

test('unused loop bindings may shadow a resource without replacing its reads',async()=>{
  const src='async function* flow(input,item){await using row=item;for await(let row of input){} for await(await using row of input){}yield row.id}'
  const text=print(src)
  assert.match(text,/let row2 = temp\.value;/)
  assert.match(text,/const row2 = __using\(_stack, _row, true\);/)
  const flow=Function(lower(src,generator)+'\nreturn flow')()
  const log=[]
  const hold=id=>({id,[asyncKey](){log.push(id)}})
  assert.deepEqual(await collect(flow([hold(1),hold(2)],hold(3))),[3])
  assert.deepEqual(log,[1,2,3])
})

test('static module requests stay ordered outside the resource lifetime',async()=>{
  const src='using first=open(1);import "./a";export * from "./b";export {value as result} from "./c";using last=open(2)'
  const text=print(src,{using:false})
  assert.match(text,/^import "\.\/a";\nexport \* from "\.\/b";\nexport \{ value as result \} from "\.\/c";\nvar _stack = \[\];/)
  assert.match(text,/try \{\s+var first = __using\(_stack, open\(1\)\);\s+var last = __using\(_stack, open\(2\)\);/)
  const trace=[]
  const close=Symbol.dispose||Symbol.for('Symbol.dispose')
  globalThis.resourceTest68={trace,open(n){trace.push(n);return {[close](){trace.push(-n)}}}}
  const uri=s=>'data:text/javascript,'+encodeURIComponent(s)
  try {
    const dep=n=>JSON.stringify(uri('globalThis.resourceTest68.trace.push('+n+');export const value=42'))
    const source='using a=globalThis.resourceTest68.open(1);import '+dep(10)+';export {value} from '+dep(20)+';using b=globalThis.resourceTest68.open(2)'
    const {value}=await import(uri(lower(source,{using:false})))
    assert.equal(value,42)
    assert.deepEqual(trace,[10,20,1,2,-2,-1])
  } finally {delete globalThis.resourceTest68}
})

test('pre-link resource exports refer to the bindings initialized inside the disposal region',async()=>{
  const file='some-path.js'
  const src='using res=null;export class Box { value=[res,Box] } export default [res]'
  const opts={...settings(src,{using:false}),files:{[file]:src},entryPoints:[file]}
  const text=printBundle(opts).outputFiles[0].text
  assert.match(text,/try \{\s+var res = __using\(_stack, null\);\s+var Box = class _Box/)
  assert.match(text,/export \{\n  Box,\n  some_path_default as default\n\};/)
  const helpers='function __using(stack,value){return value} function __callDispose(stack,e,failed){if(failed)throw e}'
  const {Box,default:values}=await import('data:text/javascript,'+encodeURIComponent(helpers+text))
  assert.deepEqual(values,[null])
  assert.deepEqual(new Box().value,[null,Box])
})

test('an early read of an exported resource still throws before its registration',async()=>{
  const src='using first=null;export default later;using later=null'
  const code=lower(src,{using:false})
  await assert.rejects(import('data:text/javascript,'+encodeURIComponent(code)),ReferenceError)
})

test('module-level iteration can use await without a native for-await loop',async()=>{
  const src='export const out=[]; for await(const n of [Promise.resolve(3),4])out.push(n)'
  const code=lower(src,iteration)
  assert.doesNotMatch(code,/for await/)
  assert.match(code,/await /)
  const mod=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.deepEqual(mod.out,[3,4])
  assert.throws(()=>lower(src,{...iteration,'top-level-await':false}),/Top-level await/)
  for(const format of ['cjs','iife']){
    assert.throws(()=>transformSync(src,{format,supported:iteration}),/top-level await/i)
  }
})

test('a labelled module resource loop closes each binding before its iterator',async()=>{
  const source=`
    export const log=[]
    function* each(){
      try{yield {[Symbol.asyncDispose||Symbol.for('Symbol.asyncDispose')](){log.push('release')}}}
      finally{log.push('close')}
    }
    stop:for await(await using item of each()){log.push('body');break stop}
  `
  const code=lower(source,iteration)
  assert.doesNotMatch(code,/for await|await using/)
  const {log}=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.deepEqual(log,['body','release','close'])
})

test('top-level await remains usable when only ordinary async functions are lowered',async()=>{
  const src='async function load(){return 41} export const value=(await load())+1'
  const code=lower(src,{'async-await':false,'top-level-await':true})
  assert.doesNotMatch(code,/async function/)
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(code))).value,42)
})

test('a CommonJS async arrow reads the original lexical exports object',async()=>{
  const options=src=>({...settings(src,{'async-await':false}),bundle:true,format:'esm'})
  const load=async src=>(await import('data:text/javascript,'+encodeURIComponent(buildSync(options(src)).outputFiles[0].text))).default
  const source='exports.self=async()=>this;exports.name="entry";exports.read=async()=>this.name'
  const text=printBundle(options(source)).outputFiles[0].text
  assert.match(text,/exports\.self = \(\) => __async\(exports, null, function\* \(\) \{\s+return exports;/)
  const api=await load(source)
  assert.equal(await api.self.call({}),api)
  assert.equal(await api.read.call({name:'other'}),'entry')
  const rebound=await load('exports.self=async()=>this;exports={changed:true}')
  assert.equal(await rebound.self(),rebound)
  const method=await load('exports.make=function(){return async()=>this}')
  const receiver={}
  assert.equal(await method.make.call(receiver)(),receiver)
})
