import {buildSync,printBundle,transformSync} from '../index.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {runInNewContext} from 'node:vm'

function bundle(entry,dep,options={}) {
  const files={'entry.js':entry,'dep.js':dep}
  return buildSync({files,entryPoints:['entry.js'],write:false,bundle:true,format:'esm',minifySyntax:true,
    mangleProps:/^_/, ...options}).outputFiles[0].text
}
function load(code) {
  return import('data:text/javascript,'+encodeURIComponent(code))
}

test('linked constants retain shorthand keys, remapped and public names, and lexical shadows', async()=>{
  const code=bundle(`
    import {value,_cost,read} from './dep.js'
    const offset=2
    export const result=[{value,_cost}, read(), offset, (function(value){return value})(9)]
  `,`
    export const value=7
    export const _cost=-5
    export function read(){return value}
  `)
  assert.deepEqual((await load(code)).result,[{value:7,a:-5},7,2,9])
  assert.match(code,/\{ value: 7, a: -5 \}/)
  assert.doesNotMatch(code,/\b(?:const|var) (?:value|_cost)\s*=/)
})

test('inlining reads never removes a re-exported binding', async()=>{
  const code=bundle('import {count} from "./dep.js"; export {count}; export const pair=[count,count]',
    'export const count=6')
  const ns=await load(code)
  assert.deepEqual([ns.count,ns.pair],[6,[6,6]])
  assert.match(code,/\[6, 6\]/)
  assert.match(code,/\b(?:const|var) count = 6;/)
})

test('a read through a hoisted function before initialization still throws',async()=>{
  const code=bundle('import {late} from "./dep.js";export const n=late',
    'check(); export const late=8; function check(){return late}')
  await assert.rejects(load(code),ReferenceError)
})

test('negative values preserve operator precedence and the prototype shorthand is an own property',async()=>{
  const code=bundle('import {__proto__,n} from "./dep.js";export const output=[{__proto__}, n ** 2, 5-n]',
    'export const __proto__=7;export const n=-3',{mangleProps:/never/})
  const [obj,square,sub]=(await load(code)).output
  assert.deepEqual([Object.keys(obj),obj.__proto__,Object.getPrototypeOf(obj)===Object.prototype,square,sub],
    [['__proto__'],7,true,9,8])
})

test('pre-link declarations can widen but a hoisted function keeps its delayed read',()=>{
  const files={'entry.js':'import {delay} from "./dep.js";export const result=delay',
    'dep.js':'read(); export const delay=4; function read(){return delay}'}
  const code=printBundle({files,entryPoints:['entry.js'],bundle:true,write:false,format:'esm',
    minifySyntax:true}).outputFiles[0].text
  assert.match(code,/read\(\);\nvar delay = 4;\nfunction read\(\) \{\n  return delay;/)
})

test('hoisted module vars and deferred class initializers are inert, string membership is not a directive',async()=>{
  const source=`
    export function run(data,key,record) {
      ({ "_label": item })
      ;(class { "_label" = record("unused") })
      var {"_label":item}=data
      "_label" in item;
      key in item;
    }
    ({ "_label": data })
    ;(class { "_label" = missing() })
    var {"_label":data}={}
  `
  const code=transformSync(source,{minifySyntax:true,mangleProps:/^_/}).code
  let calls=[]
  const item=new Proxy({},{has(target,key){calls.push(key);return false}})
  ;(await load(code)).run({_label:item},'other',s=>calls.push(s))
  assert.deepEqual(calls,['_label','other'])
  assert.doesNotMatch(code,/class|missing|\(\{ _label: data \}\)/)
  assert.match(code,/"_label" in item, key in item;/)
})

test('discarded expressions still evaluate computed keys, statics and shadowed lexical reads',async()=>{
  const code=transformSync(`
    var value
    export function run(record,key){
      ({ [key]: value })
      ;(class { [key]=record("unused"); static x=record("static") })
      ;{ ({ k:value });let value=0 }
    }
  `,{minifySyntax:true}).code
  const calls=[],key={[Symbol.toPrimitive](hint){calls.push(hint);return 'computed'}}
  const {run}=await load(code)
  assert.throws(()=>run(name=>calls.push(name),key),ReferenceError)
  assert.deepEqual(calls,['default','string','static'])
})

test('a script-level var may read through a global accessor',()=>{
  const code=transformSync('({ a: slot }); var slot;', {minifySyntax:true}).code
  assert.match(code,/slot.*slot/s)
  let reads=0
  runInNewContext(code,{get slot(){reads++;return 'bound'}})
  assert.equal(reads,1)
})

test('quoted literal keys are inert and adjacent var patterns preserve initializer order',async()=>{
  const {code}=transformSync(`
    ({ ["_hidden"]: value })
    ;var {"_first":value}=create(1);
    var {["_second"]:other}=create(2);
    export const result=[value,other]
    function create(n) {
      return {_first:n,_second:n}
    }
  `,{mangleProps:/^_/,mangleQuoted:true,minifySyntax:true,
    mangleCache:{_first:'a',_second:'b',_hidden:'c'}})
  assert.deepEqual((await load(code)).result,[1,2])
  assert.doesNotMatch(code,/\["c"\]/)
  assert.match(code,/var \{ a: value \} = create\(1\), \{ \["b"\]: other \} = create\(2\);/)
})

test('a parameter named undefined may provide an observable class key',()=>{
  const {code}=transformSync(`
    function apply(undefined) { (class { [undefined]() {} }); }
    apply(key)
  `,{minifySyntax:true})
  const calls=[]
  new Function('key',code)({[Symbol.toPrimitive](hint){calls.push(hint);return 'name'}})
  assert.deepEqual(calls,['string'])
})

test('negative heritage remains a valid expression and throws during class evaluation',async()=>{
  for(const minifyWhitespace of [true,false]) {
    const source=bundle('import {base} from "./dep.js";export const child=class extends base {}',
      'export const base=-2',{minifyWhitespace})
    await assert.rejects(load(source),TypeError)
  }
})

test('discarding a class before a string cannot enable strict mode',()=>{
  const {code}=transformSync('function inspect(){(class { field=1 });"use strict";return this}send(inspect())',
    {minifySyntax:true})
  let receiver
  new Function('send',code)(x=>{receiver=x})
  assert.equal(receiver,globalThis)
})

test('cycles and direct eval keep runtime bindings even when literal values are known',async()=>{
  const cycle=bundle('import {first} from "./dep.js";export const late=7;export const pair=[first,late]',
    'import {late} from "./entry.js";export const first=late')
  assert.deepEqual((await load(cycle)).pair,[undefined,7])
  const named=bundle('import {localValue} from "./dep.js";export const pair=[localValue,eval("localValue")]',
    'export const localValue=3')
  assert.deepEqual((await load(named)).pair,[3,3])
})
