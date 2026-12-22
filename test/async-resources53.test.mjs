import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const close=Symbol.dispose||Symbol.for('Symbol.dispose')
const closeAsync=Symbol.asyncDispose||Symbol.for('Symbol.asyncDispose')
const down={'async-await':false}
const gen={'async-generator':false}
const emit=(source,supported,minify=false)=>transformSync(source,{supported,minify}).code

test('async lowering owns mixed sync and async resources in the same scope',async()=>{
 const source='return async function(make){using a=make(1);await using b=await make(2);using c=make(3);return a.n+b.n+c.n}'
 for(const minify of [false,true]){
   const code=emit(source,down,minify)
   assert.doesNotMatch(code,/\busing\s/)
   const events=[]
   const create=n=>({n,[close](){events.push(-n)},async [closeAsync](){events.push(n);await 0;events.push(10+n)}})
   const result=Function(code)()(create)
   assert.deepEqual(events,[])
   assert.equal(await result,6)
   assert.deepEqual(events,[-3,2,12,-1])
 }
})

test('async resource disposal waits on generator return before draining pending next calls',async()=>{
 for(const body of [
   'return async function* work(r) {BODY}',
   'return (async function*(r) {BODY})',
   'return {async *work(r){BODY}}.work',
   'class Task {async *work(r){BODY}}return Task.prototype.work',
   'return (class {static async *work(r){BODY}}).work',
 ])for(const minify of [false,true]){
   const code=emit(body.replace('BODY','await using hold=await r; yield 1;yield 2'),gen,minify)
   assert.doesNotMatch(code,/\busing\s/)
   const log=[]
   let release
   const iter=Function(code)()({[closeAsync](){log.push('closing');return new Promise(resolve=>{release=resolve})}})
   assert.deepEqual(await iter.next(),{value:1,done:false})
   const stopped=iter.return(42).then(step=>{log.push('return');return step})
   const pending=iter.next().then(step=>{log.push('next');return step})
   await new Promise(resolve=>setImmediate(resolve))
   assert.deepEqual(log,['closing'])
   release()
   assert.deepEqual(await stopped,{value:42,done:true})
   assert.deepEqual(await pending,{value:undefined,done:true})
   assert.deepEqual(log,['closing','return','next'])
 }
})

test('for-await disposes iteration bindings before closing and preserves thrown completions',async()=>{
 for(const head of ['for await(await using value of stream)','for await(using value of stream)','for(await using value of stream)']){
   const opts=head.startsWith('for await')?gen:down
   const code=emit('return async function(stream,events){'+head+'{events.push(value.n);if(value.n===1)continue;break}}',opts)
   const log=[]
   const resource=n=>({n,[close](){log.push(-n)},async [closeAsync](){await 0;log.push(-n)}})
   function* stream(){try{yield resource(1);yield resource(2);yield resource(3)}finally{log.push('end')}}
   await Function(code)()(stream(),log)
   assert.deepEqual(log,[1,-1,2,-2,'end'])
 }
 const work=Function(emit('return async function(r){await using item=r;throw "body"}',down))()
 await assert.rejects(work({async [closeAsync](){throw 'close'}}),err=>
   err.name==='SuppressedError' && err.error==='close' && err.suppressed==='body')
})

test('unsupported async syntax lowers only resource scopes that need suspension',()=>{
 const src='function sync(){using a=open()} async function task(){await using b=read()} async function* steps(){await using c=next();yield c}'
 const onlyGen=emit(src,gen)
 assert.match(onlyGen,/using a = open\(\)/)
 assert.match(onlyGen,/await using b = read\(\)/)
 assert.doesNotMatch(onlyGen,/await using c/)
 const task=emit(src,{...down,...gen})
 assert.match(task,/using a = open\(\)/)
 assert.doesNotMatch(task,/await using/)
 assert.throws(()=>emit('function bad(){await using a=read()}',down),SyntaxError)
 assert.throws(()=>emit('await using x = read()',{'top-level-await':false}),/Top-level await/)
})

test('namespace resource lifetime spans exported property initialization',()=>{
 for(const minify of [false,true]){
   const source='namespace Store {export let a=log(1)\n using r: Handle = open()\nexport let value=a+r.n\nlog(value)} return Store.value'
   const {code}=transformSync(source,{loader:'ts',supported:{using:false},minify})
   const events=[]
   assert.equal(Function('log','open',code)(n=>{events.push(n);return n},()=>({n:41,[close](){events.push('closed')}})),42)
   assert.deepEqual(events,[1,42,'closed'])
 }
 for(const body of ['await 1','if(test)await 1','await using a=open()']){
   assert.throws(()=>transformSync('namespace X {'+body+'}',{loader:'ts'}),/"await" can only be used inside/)
 }
 assert.throws(()=>transformSync('namespace X {using a;}',{loader:'ts'}),SyntaxError)
 assert.throws(()=>transformSync('namespace X {export using a=b}',{loader:'ts'}),SyntaxError)
})
