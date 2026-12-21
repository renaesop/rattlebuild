import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(source,options={})=>transformSync(source,{target:'es2019',...options}).code
const run=(source,options)=>Function(lower(source,options))()

test('coalescing reports each conflicting top-level operator and explains both groups',()=>{
  assert.throws(()=>lower('x ?? y && z || w'),error=>{
    assert.ok(error instanceof SyntaxError)
    assert.deepEqual(error.errors.map(e=>[e.text,e.location.column,e.location.length]),[
      ['Cannot use "&&" with "??" without parentheses',7,2],
      ['Cannot use "||" with "??" without parentheses',12,2],
    ])
    assert.deepEqual(error.errors[0].notes,[{
      text:'Expressions of the form "x ?? y && z" are not allowed in JavaScript. You must disambiguate between "(x ?? y) && z" and "x ?? (y && z)" by adding parentheses.',
      location:null,
    }])
    return true
  })
  assert.throws(()=>lower('x || y && z ?? w'),/Cannot use "\?\?" with "\|\|"/)
  assert.deepEqual(run('return [false ?? (1 || 2), (false || null) ?? 3]'),[false,3])
})

test('optional computed keys permit comma expressions and skip the entire key on null',()=>{
  assert.deepEqual(run('let i = 0; const x = {1: 7}; return [null?.[i++, 1], x?.[i++, 1], i]'),[undefined,7,1])
  assert.throws(()=>lower('x?.[key(),]'),SyntaxError)
})

test('suspended chain segments retain the receiver and do not touch skipped keys or arguments',async()=>{
  const source=`return async function(run) {
    const seen = []
    let obj = {n:40, get f(){ seen.push("read"); obj=null; return method }}
    function method(x){ seen.push(this.n); return {n:this.n+x} }
    method.call = null
    async function visit(x){ seen.push(x); return x }
    const value = (run ? obj : null)?.[await visit("f")]?.(await visit(2))?.n
    return [value, seen]
  }`
  for(const minify of [false,true]) {
    const f=run(source,{minify})
    assert.deepEqual(await f(false),[undefined,[]])
    assert.deepEqual(await f(true),[42,['f','read',2,40]])
  }
})

test('grouped calls keep the receiver but evaluate suspended arguments on the null path',async()=>{
  const f=run(`return async function(obj, arg){
    try {return (obj?.m)(await arg())} catch (e) {return e.name}
  }`)
  let count=0
  const arg=async()=>++count
  assert.equal(await f(null,arg),'TypeError')
  assert.equal(await f({n:40,m(x){return x+this.n}},arg),42)
  assert.equal(count,2)
})

test('generator keys and arguments can suspend independently inside an if condition',()=>{
  const g=run('return function*(obj){if(obj?.[yield "key"]?.(yield "arg")) return 42;return 0}')
  assert.deepEqual(g(null).next(),{done:true,value:0})
  const i=g({n:3, check(x){return this.n===x}})
  assert.deepEqual(i.next(),{done:false,value:'key'})
  assert.deepEqual(i.next('check'),{done:false,value:'arg'})
  assert.deepEqual(i.next(3),{done:true,value:42})
})

test('suspended logical assignment captures the property before yielding and skips writes on short circuit',async()=>{
  const f=run(`return async function(obj,key,fetch){
    let current=obj
    const value=current[key] ??= await fetch(()=>{current={}})
    return [value,obj.x,current.x]
  }`)
  const seen=[]
  const key={toString(){seen.push('key');return 'x'}}
  async function fetch(reset){seen.push('fetch');reset();return 7}
  assert.deepEqual(await f({x:0},key,fetch),[0,0,0])
  assert.deepEqual(await f({},key,fetch),[7,7,undefined])
  assert.deepEqual(seen,['key','key','fetch'])
})

test('concurrent concise async arrows have independent temporary values and preserve rejection',async()=>{
  const read=run('return async (obj, key) => obj?.[await key]?.value ?? "missing"')
  let resume
  const first=read({k:{value:41}},new Promise(resolve=>{resume=resolve}))
  assert.equal(await read({k:{value:42}},'k'),42)
  resume('k')
  assert.equal(await first,41)
  assert.equal(await read(null,{then(){throw Error('must skip')}}),'missing')
  const reason=Error('rejected')
  await assert.rejects(read({},Promise.reject(reason)),error=>error===reason)
})

test('lowering a suspended fallback cannot name an anonymous left operand',async()=>{
  const read=run('return async function(){return [((function(){}) ?? await 0).name, ((class {}) ?? await 0).name]}')
  assert.deepEqual(await read(),['',''])
})

test('a grouped optional call retains the method reference across two suspensions',async()=>{
  const f=run('return async (obj,k,x) => (obj?.[await k()])?.(await x())')
  const events=[]
  const key=async()=>{events.push('key');return 'm'}
  const arg=async()=>{events.push('arg');return 2}
  assert.equal(await f(null,key,arg),undefined)
  assert.equal(await f({},key,arg),undefined)
  assert.equal(await f({n:40,m(x){return this.n+x}},key,arg),42)
  assert.deepEqual(events,['key','key','arg'])
})

test('suspicious nullish coalescing reports the operator and the actual left operand',()=>{
  const warning=transformSync('x = a === b ?? y').warnings[0]
  assert.equal(warning.id,'suspicious-nullish-coalescing')
  assert.equal(warning.text,'The "??" operator here will always return the left operand')
  assert.deepEqual([warning.location.column,warning.location.length],[12,2])
  const note=warning.notes[0]
  assert.equal(note.text,'The left operand of the "??" operator here will never be null or undefined, so it will always be returned. This usually indicates a bug in your code:')
  assert.deepEqual([note.location.column,note.location.length],[4,7])
  const warn=transformSync('let x: number = void sideEffect() ?? 2',{loader:'ts'}).warnings
  assert.equal(warn.length,1)
  assert.equal(warn[0].text,'The "??" operator here will always return the right operand')
  assert.equal(warn[0].notes[0].text,'The left operand of the "??" operator here will always be null or undefined, so it will never be returned. This usually indicates a bug in your code:')
})

test('coalescing warnings distinguish complete operands, literals, erased types and properties',()=>{
  for(const left of ['{...obj}', '(arg=>arg)', 'n < limit', 'typeof obj']) {
    assert.equal(transformSync('x = '+left+' ?? y').warnings.length,1)
  }
  for(const left of ['null','undefined','false','true','1','0','obj.value','({x:0}).y','(arg=>arg)()', 'get()?.x','(a ? 1 : null)']) {
    assert.deepEqual(transformSync('x = '+left+' ?? y').warnings,[])
  }
  assert.deepEqual(transformSync('const n = (obj.x as number | null) ?? 0',{loader:'ts'}).warnings,[])
})

test('coalescing warnings honor the public suppression and error policies',()=>{
  const source='value = a === b ?? false'
  const id='suspicious-nullish-coalescing'
  assert.deepEqual(transformSync(source,{logOverride:{[id]:'silent'}}).warnings,[])
  assert.throws(()=>transformSync(source,{logOverride:{[id]:'error'}}),error=>error.errors?.[0]?.id===id)
})

test('property names and identifiers containing eval do not mark an async expression as direct eval',async()=>{
  const read=run('return async (obj,evaluate) => obj[await evaluate()]?.(await obj?.eval())')
  assert.equal(await read({n:40,eval(){return 2},read(x){return this.n+x}},async()=>'read'),42)
  assert.throws(()=>lower('return async obj=>obj?.[await eval("x")]'),SyntaxError)
})
