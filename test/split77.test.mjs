import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {buildSync,printBundle} from '../index.mjs'

const split={format:'esm',bundle:true,splitting:true,write:false,outdir:'out',metafile:true}
function emit(t,files,options={}){
  const result=buildSync({...split,files,entryPoints:Object.keys(files),outExtension:{'.js':'.mjs'},...options})
  const dir=mkdtempSync(join(tmpdir(),'live-entry-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of result.outputFiles){
    assert.ok(file.path.startsWith('/out/'))
    const name=join(dir,file.path.slice(5))
    mkdirSync(dirname(name),{recursive:true})
    writeFileSync(name,file.contents)
  }
  return {open:name=>import(pathToFileURL(join(dir,name+'.mjs'))),result}
}

test('an empty lexical export shares a named initializer with the requiring entry',()=>{
  const files={'ledger.js':'export let total','reader.js':'export let state=require("./ledger")'}
  const {outputFiles}=printBundle({...split,files,entryPoints:Object.keys(files)})
  assert.deepEqual(outputFiles.map(f=>f.path),['/out/ledger.js','/out/reader.js','/out/chunk-YGGXZWSM.js'])
  assert.equal(outputFiles[0].text,'import {\n  init_ledger,\n  total\n} from "./chunk-YGGXZWSM.js";\ninit_ledger();\nexport {\n  total\n};\n')
  assert.equal(outputFiles[1].text,'import {\n  __toCommonJS,\n  init_ledger,\n  ledger_exports\n} from "./chunk-YGGXZWSM.js";\n\n// reader.js\nvar state = (init_ledger(), __toCommonJS(ledger_exports));\nexport {\n  state\n};\n')
  assert.equal(outputFiles[2].text,'// ledger.js\nvar ledger_exports = {};\n__export(ledger_exports, {\n  total: () => total\n});\nvar total;\nvar init_ledger = __esm({\n  "ledger.js"() {\n  }\n});\n\nexport {\n  __toCommonJS,\n  total,\n  ledger_exports,\n  init_ledger\n};\n')
})

test('the shared module hoists functions while assignments and effects wait for evaluation',()=>{
  const files={'cart.js':'export let amount=4;export function add(n){amount += n}globalThis.calls++',
    'cartreader.js':'export const peek=()=>require("./cart")'}
  const {outputFiles}=printBundle({...split,files,entryPoints:Object.keys(files)})
  assert.equal(outputFiles[2].path,'/out/chunk-UPVDQ7WJ.js')
  assert.match(outputFiles[2].text,/function add\(n\) \{\n  amount \+= n;\n\}\nvar amount;\nvar init_cart = __esm\(\{\n  "cart.js"\(\) \{\n    amount = 4;\n    globalThis.calls\+\+;/)
  assert.match(outputFiles[1].text,/var peek = \(\) => \(init_cart\(\), __toCommonJS\(cart_exports\)\);/)
})

test('one cached require view serves multiple consumers without eager execution',async t=>{
  t.after(()=>{delete globalThis.__cartRuns})
  const files={
    'cart.js':'export let amount=4;export function add(n){amount+=n}export {amount as total};globalThis.__cartRuns++',
    'first.js':'export const peek=()=>require("./cart")',
    'second.js':'export function load(){return require("./cart")}',
  }
  for(const producerFirst of [false,true]){
    globalThis.__cartRuns=0
    const {open,result}=emit(t,files)
    const early=producerFirst?await open('cart'):undefined
    const [first,second]=await Promise.all([open('first'),open('second')])
    assert.equal(globalThis.__cartRuns,producerFirst?1:0)
    const common=first.peek()
    assert.equal(common,second.load())
    assert.equal(common.__esModule,true)
    assert.equal(Reflect.set(common,'amount',10),false)
    common.add(3)
    const cart=await open('cart')
    assert.deepEqual([cart.amount,cart.total],[7,7])
    if(early)assert.equal(early,cart)
    cart.add(2)
    assert.equal(second.load().amount,9)
    assert.equal(globalThis.__cartRuns,1)
    assert.deepEqual(Object.keys(cart),['add','amount','total'])
    assert.deepEqual(result.metafile.outputs['out/cart.mjs'].exports,['add','amount','total'])
  }
})

test('an abrupt completion is cached and no partial view is handed out on retry',async t=>{
  globalThis.__failedRuns=0
  t.after(()=>{delete globalThis.__failedRuns})
  const files={'bad.js':'export let value=0;globalThis.__failedRuns++;throw Error("unavailable")',
    'source.js':'export const load=()=>require("./bad")'}
  const {open}=emit(t,files)
  const source=await open('source')
  assert.equal(globalThis.__failedRuns,0)
  let reason
  assert.throws(source.load,e=>{reason=e;return e.message==='unavailable'})
  await assert.rejects(open('bad'),e=>e===reason)
  assert.throws(source.load,e=>e===reason)
  assert.equal(globalThis.__failedRuns,1)
})

test('transitive dependencies retain their evaluation order with the wrapper linker',async t=>{
  globalThis.__order77=[]
  t.after(()=>{delete globalThis.__order77})
  const files={
    'first.js':'import {value} from "./base";globalThis.__order77.push("first");export function read(){return value()}',
    'base.js':'globalThis.__order77.push("base");export const value=()=>42',
    'second.js':'export const load=()=>require("./first")',
  }
  const {open}=emit(t,files,{entryPoints:['first.js','second.js']})
  const second=await open('second')
  assert.deepEqual(globalThis.__order77,[])
  assert.equal(second.load().read(),42)
  assert.equal((await open('first')).read,second.load().read)
  assert.deepEqual(globalThis.__order77,['base','first'])
})

test('a reentrant require observes the same table and skips a second initializer call',async t=>{
  t.after(()=>{delete globalThis.__peek77})
  const files={
    'state.js':'export let value=2;globalThis.__peek77();value++',
    'use.js':'export const load=()=>require("./state")',
  }
  const {open}=emit(t,files)
  const {load}=await open('use')
  const observations=[]
  let during
  globalThis.__peek77=()=>{during=load();observations.push(during.value)}
  const final=load()
  assert.deepEqual(observations,[2])
  assert.equal(during,final)
  assert.equal(during.value,3)
  assert.equal((await open('state')).value,3)
})

test('generated helper bindings avoid names in both modules and nested methods',async t=>{
  const files={
    'item.js':'export let init_item=2;export function __esm(){return ++init_item}',
    'reader.js':'export function get(require_item,item_exports,__toCommonJS){return [require("./item"),require_item,item_exports,__toCommonJS]}',
  }
  const {open}=emit(t,files)
  const [view,...args]=(await open('reader')).get(7,8,9)
  const item=await open('item')
  assert.deepEqual(args,[7,8,9])
  assert.equal(view.__esm(),3)
  assert.equal(item.init_item,3)
  item.__esm()
  assert.equal(view.init_item,4)
})

test('bare and repeated var declarations preserve assignments, loop writes and source order',async t=>{
  const files={
    'state.js':'export var one;var one=2;var one;export var a,b;export function step(){one++;a=one}for(var i=0;i<3;i++)var key=i;export {i,key}',
    'get.js':'export const read=()=>require("./state")',
  }
  const text=printBundle({...split,files,entryPoints:Object.keys(files)}).outputFiles[2].text
  assert.match(text,/var one, one, one, a, b, key, i;/)
  assert.match(text,/one = 2;\s+for \(i = 0; i < 3; i\+\+\) key = i;/)
  const {open}=emit(t,files)
  const esm=await open('state')
  const api=(await open('get')).read()
  assert.deepEqual([esm.one,esm.a,esm.b,api.key,api.i],[2,undefined,undefined,2,3])
  api.step()
  assert.deepEqual([esm.one,esm.a],[3,3])
})

test('a recursive require before a lexical initialization reads the original TDZ',async t=>{
  t.after(()=>{delete globalThis.__before77})
  for(const source of [
    'globalThis.__before77();export let value=7',
    'export let value=globalThis.__before77()',
    'export let n=3;globalThis.__before77();export default n',
  ]){
    const files={'state.js':source,'use.js':'export const read=()=>require("./state")'}
    const {open}=emit(t,files)
    const {read}=await open('use')
    let early
    const key=source.includes('default')?'default':'value'
    globalThis.__before77=()=>{
      early=read()
      assert.throws(()=>early[key],ReferenceError)
      return 7
    }
    const esm=await open('state')
    assert.equal(read(),early)
    assert.equal(early[key],key==='default'?3:7)
    assert.equal(esm[key],early[key])
  }
})

test('a default value is saved before effects while exported aliases remain live',async t=>{
  globalThis.__saved77=0
  t.after(()=>{delete globalThis.__saved77})
  const files={
    'state.js':'export let value=3;export function bump(){++value}export default value;export {value as latest};globalThis.__saved77++',
    'get.js':'export const read=()=>require("./state")',
    'again.js':'export const read=()=>require("./state")',
  }
  const {open}=emit(t,files)
  const readers=await Promise.all([open('get'),open('again')])
  assert.equal(globalThis.__saved77,0)
  const api=readers[0].read()
  assert.equal(readers[1].read(),api)
  const esm=await open('state')
  api.bump()
  assert.deepEqual([esm.value,esm.latest,esm.default],[4,4,3])
  assert.equal(globalThis.__saved77,1)
})

test('a hoisted method may read a later mutable export after an effect-free prefix',async t=>{
  globalThis.__runs77=0
  t.after(()=>{delete globalThis.__runs77})
  const files={
    'state.js':'export function bump(){return ++value}export let value=2;globalThis.__runs77++',
    'get.js':'export const read=()=>require("./state")',
  }
  const {open}=emit(t,files)
  const {read}=await open('get')
  assert.equal(globalThis.__runs77,0)
  const esm=await open('state')
  assert.equal(read().bump(),3)
  assert.equal(esm.value,3)
  assert.equal(globalThis.__runs77,1)
})

test('an invoked function before a later declaration still sees its TDZ',async t=>{
  const files={
    'state.js':'export function read(){return value}read();export let value=2',
    'get.js':'export const load=()=>require("./state")',
  }
  const {open}=emit(t,files)
  const {load}=await open('get')
  assert.throws(load,ReferenceError)
  await assert.rejects(open('state'),ReferenceError)
})
