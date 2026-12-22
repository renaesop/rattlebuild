import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

const shake=(input,options={})=>transformSync(input,{treeShaking:true,...options}).code
const bundle=(input,options={})=>buildSync({files:{'app.js':input},entryPoints:['app.js'],
  format:'esm',write:false,bundle:true,...options}).outputFiles[0].text

test('tree shaking removes unused scalar Symbol calls, but still evaluates the conditional test',()=>{
  for(const call of ['Symbol','Symbol.for']){
    const input='const a='+call+'(true);const b='+call+'(2n);const c='+call+'("gone");'+
      'const d='+call+'(/* @__PURE__ */ (()=>true)()?"gone":"also gone");'+
      'const e='+call+'(choose()?"left":"right")'
    for(const minify of [false,true]){
      const output=shake(input,{minify})
      assert.doesNotMatch(output,/gone|2n/)
      let hits=0
      Function('choose',output)(()=>{hits++;return false})
      assert.equal(hits,1)
    }
    assert.doesNotMatch(bundle(input),/gone|2n/)
    assert.match(shake(input,{treeShaking:false}),/gone/)
    assert.match(shake(input,{ignoreAnnotations:true}),/also gone/)
  }
  assert.equal(shake('const a=Symbol();const b=Symbol(null);const c=Symbol.for(undefined);'),'')
  assert.match(shake('const a=Symbol.for();const b=Symbol(1,2);'),/Symbol\.for\(\)/)
})

test('Symbol calls keep coercions, throws, spread arguments, aliases and shadowed bindings',()=>{
  for(const call of ['Symbol','Symbol.for']){
    const events=[]
    const src='const a='+call+'({toString(){note(1);return "x"}});'+
      'const b='+call+'(note(2)); const c='+call+'(...[note(3)]);'+
      'const d='+call+'(note(4),note(5));const e='+call+'(flag?{toString(){note(6);return "x"}}:"x")'
    Function('note','flag',shake(src))(n=>events.push(n),true)
    assert.deepEqual(events,[1,2,3,4,5,6])
    assert.throws(Function(shake('const a='+call+'(Symbol.iterator)')),TypeError)
    assert.throws(Function(shake('const a=new '+call+'("x")')),TypeError)
    assert.throws(Function(shake('const a='+call+'("x");let Symbol')),ReferenceError)
    assert.throws(Function(shake('const a='+call+'(undefined);let undefined')),ReferenceError)
    for(const minify of [false,true]){
      const expression=shake('const a='+call+'("x").missing()',{minify})
      assert.doesNotMatch(expression,/__PURE__/)
      assert.throws(Function(expression),TypeError)
    }
  }
  const calls=[]
  Function('record',shake('function Symbol(x){record(x)}; const x=Symbol("shadowed")'))(x=>calls.push(x))
  Function('record',shake('const Symbol={for(x){record(x)}};const x=Symbol.for("local")'))(x=>calls.push(x))
  assert.deepEqual(calls,['shadowed','local'])
  assert.match(shake('var a=Symbol("keep")',{target:'es5'}),/Symbol\(/)
  assert.match(shake('const a=Symbol.for("keep"); Symbol.for=other'),/keep/)
  assert.match(shake('const a=Symbol("keep");eval("a")'),/keep/)
  assert.match(shake('const a=Symbol("keep");globalThis.Symbol=other'),/keep/)
})

test('well-known Symbol reads can disappear only when every computed key is inert',()=>{
  const input='class Unused { *[Symbol.iterator]() {} } const obj={ [Symbol["iterator"]](){} };'+
    'const remove=Symbol.dispose; const retain={ [Symbol.iterator](){}, [read()]:1 };'+
    'class Other { [Symbol.unknown](){} }'
  const code=shake(input)
  assert.doesNotMatch(code,/Unused|obj|remove/)
  assert.match(code,/Symbol\.unknown/)
  let reads=0
  Function('read',code)(()=>++reads)
  assert.equal(reads,1)
  const logs=[]
  Function('record',shake('const Symbol={get iterator(){record("getter")}};class C{[Symbol.iterator](){}}'))(x=>logs.push(x))
  assert.deepEqual(logs,['getter'])
  assert.throws(Function(shake('const unused=Symbol.dispose;let Symbol')),ReferenceError)
  assert.match(shake('var v=Symbol.iterator',{target:'es5'}),/Symbol\.iterator/)
  assert.match(shake('const v=Symbol.dispose',{supported:{using:false}}),/Symbol\.dispose/)
})

test('only unused synchronous nullish resources are removable',async()=>{
  const input='using omitNull=null; using omitUndef=undefined; using keep=null;'+
    'await using keepAsync=null; await using keepUndef=undefined; using invalid={}; report(keep)'
  const code=shake(input)
  assert.doesNotMatch(code,/omitNull|omitUndef/)
  assert.match(code,/using keep = null/)
  assert.match(code,/await using keepAsync/)
  assert.match(code,/await using keepUndef/)
  assert.match(code,/using invalid/)
  assert.match(shake('using u=undefined;let undefined=4'),/using u/)
  assert.match(shake('using u=(record(),null)'),/record\(\)/)
  assert.match(shake('using u=null;eval("u")'),/using u/)
  const lower=source=>shake(source,{supported:{using:false}})
  assert.throws(Function(lower('using invalid={}')),TypeError)
  const log=[]
  const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor
  const body=lower('using sync={ [Symbol.dispose](){record("sync")} };await using empty=null;record("body")')
  const done=AsyncFunction('record',body)(s=>log.push(s))
  log.push('after')
  await done
  assert.deepEqual(log,['body','after','sync'])
})
