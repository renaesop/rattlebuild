import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

function compile(files,options={},build=buildSync) {
  const result=build({bundle:true,format:'esm',write:false,entryPoints:['main.js'],files,...options})
  return new TextDecoder().decode(result.outputFiles[0].contents)
}
const execute=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('star conflicts exclude just the disputed names and leave live sibling declarations',async()=>{
  const files={
    'main.js':'export * from "./one"; export * from "./two"',
    'one.js':'export let value=1, shared=2; export function change(){value++}',
    'two.js':'export const shared=3, tail=4'
  }
  const code=compile(files)
  const result=await execute(code)
  assert.deepEqual(Object.keys(result),['change','tail','value'])
  assert.equal(result.value,1)
  result.change()
  assert.equal(result.value,2)
  assert.equal(result.tail,4)
  assert.doesNotMatch(code,/\bshared\b|__rb\d+_/)
  assert.throws(()=>compile({...files,'index.js':files['main.js'],'main.js':'import {shared} from "./index"; use(shared)'}),error=>{
    assert.deepEqual(error.errors.map(x=>x.text),['Ambiguous import "shared" has multiple matching exports'])
    return true
  })
})

test('unused declarations at either end of a list have no effect on remaining names',()=>{
  const code=compile({
    'main.js':'export * from "./x"; export * from "./y"',
    'x.js':'export let dup=5, first="ok", repeated=7, last=true, tail=2;',
    'y.js':'export let dup=6, repeated=9, tail=4, only=11;'
  },{},printBundle)
  assert.equal(code,'// x.js\nvar first = "ok";\nvar last = true;\n\n// y.js\nvar only = 11;\nexport {\n  first,\n  last,\n  only\n};\n')
})

test('indirect external imports retain native calls and live reads across multiple consumers',async()=>{
  const files={
    'main.js':'import {n as value, next} from "./relay"; import {read} from "./other"; export function run(){ next(); return [value,read()] }',
    'other.js':'import {n} from "./relay";export function read(){return n}',
    'relay.js':'import {count as value, next} from "data:text/javascript,export let count=0;export function next(){if(this!==undefined)throw Error();count++}";export {value as n,next}'
  }
  const code=compile(files,{external:['data:*']})
  const result=await execute(code)
  assert.deepEqual(result.run(),[1,1])
  assert.deepEqual(result.run(),[2,2])
  assert.match(code,/import \{ count as value, next \} from /)
  assert.doesNotMatch(code,/import \*|__rb\d+_/)
})

test('an exported import and a local use refer to the same external binding',async()=>{
  const files={
    'main.js':'export {n, advance, view} from "./relay"',
    'relay.js':'import {n, go} from "data:text/javascript,export let n=8;export function go(){n+=2}"; export {n,go as advance}; export function view(){ return {n} }'
  }
  const code=compile(files,{external:['data:*']})
  const result=await execute(code)
  assert.equal(result.n,8)
  result.advance()
  assert.equal(result.n,10)
  assert.deepEqual(result.view(),{n:10})
  assert.match(code,/import \{ n, go \} from /)
})

test('a relay never captures a parameter or a free global in another file',async()=>{
  const files={
    'main.js':'import {p} from "./bridge";export function call(Math){return [Math,p]} export function free(){ return Math.floor(3.9) }',
    'bridge.js':'import {n as Math} from "data:text/javascript,export const n=7"; export {Math as p}'
  }
  const result=await execute(compile(files,{external:['data:*']}))
  assert.deepEqual(result.call(13),[13,7])
  assert.equal(result.free(),3)
})

test('ambiguous exports can still have effects, reads, and throwing initializers',async()=>{
  const files={
    'main.js':'export * from "./a";export * from "./b"',
    'a.js':'export const order=[]; export let x=order.push("one"), y=order.push("two"); export function read(){ return x }',
    'b.js':'import {order} from "./a";export let x=order.push("three"), z=order.push("four")'
  }
  const result=await execute(compile(files))
  assert.deepEqual(result.order,['one','two','three','four'])
  assert.equal(result.read(),1)
  assert.equal(result.z,4)
  assert.equal('x' in result,false)
  await assert.rejects(execute(compile({...files,'b.js':'export let x=fail(), z=1; function fail(){throw Error("expected")}' })),/expected/)
})

test('tree shaking respects direct eval, unrelated reads, and the disabled setting',async()=>{
  const files={
    'main.js':'export * from "./a"; export * from "./b"',
    'a.js':'export const first=1, hidden=2; export function read(){return eval("hidden")}',
    'b.js':'export let end=3, hidden=4'
  }
  const evaluated=await execute(compile(files))
  assert.equal(evaluated.read(),2)
  assert.equal('hidden' in evaluated,false)
  const closed={...files,'a.js':'export const first=1, hidden=2; export const read=()=>hidden'}
  assert.equal((await execute(compile(closed))).read(),2)
  const plain={...files,'a.js':'export const first=1, hidden=2'}
  const full=compile(plain,{treeShaking:false})
  assert.match(full,/\bhidden\s*=\s*2/)
  assert.match(full,/\bhidden\s*=\s*4/)
  const compact=await execute(compile(plain,{minifyWhitespace:true}))
  assert.deepEqual(Object.keys(compact),['end','first'])
  assert.equal(compact.end,3)
  assert.equal(compact.first,1)
})

test('missing forwarded external names fail during native ESM instantiation',async()=>{
  const files={
    'main.js':'import {read} from "./bridge"; export const result=read',
    'bridge.js':'import {missing as read} from "data:text/javascript,export const actual=1"; export {read}'
  }
  const code=compile(files,{external:['data:*']})
  await assert.rejects(execute(code),error=>error instanceof SyntaxError && error.message.includes('missing'))
})
