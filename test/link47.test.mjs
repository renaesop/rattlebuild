import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync,printBundle} from '../index.mjs'

const options=(files,extra)=>({bundle:true,format:'esm',entryPoints:['entry.js'],write:false,files,...extra})
const code=(files,extra)=>buildSync(options(files,extra)).outputFiles[0].text
const printed=(files,extra)=>printBundle(options(files,extra)).outputFiles[0].text
const load=text=>import('data:text/javascript,'+encodeURIComponent(text))

test('CommonJS property names do not capture local variables, namespace member aliases avoid them',()=>{
  const input={'entry.js':'import * as view from "./data";let rank=9;log(view.rank,rank)','data.js':'exports.rank=2'}
  const dep='// data.js\nvar require_data = __commonJS({\n  "data.js"(exports) {\n    exports.rank = 2;\n  }\n});\n\n// entry.js\nvar view = __toESM(require_data());\n'
  assert.equal(printed(input),dep+'var rank2 = 9;\nlog(view.rank, rank2);\n')
  assert.equal(printed({...input,'entry.js':'import * as view from "./data";let rank=9;log(rank)'}),dep+'var rank = 9;\nlog(rank);\n')
  const events=[]
  Function('log',code(input))((...args)=>events.push(args))
  assert.deepEqual(events,[[2,9]])
})

test('factory local names avoid parent aliases while shorthand, shadowing and free names stay intact',()=>{
  const files={'entry.js':'import pick from "./pick";log(pick(6))',
    'pick.js':'const pick=require("./util");module.exports=function(n){return [pick(),{pick}.pick(),(pick=>pick)(n),outside]}',
    'util.js':'module.exports=function(){return 5}'}
  assert.match(printed(files),/var pick2 = require_util\(\);/)
  const results=[]
  Function('log','outside',code(files))(v=>results.push(v),7)
  assert.deepEqual(results,[[5,5,6,7]])
  const clash={'entry.js':'let rank=9;log(require("./read"),rank)','read.js':'module.exports=rank'}
  Function('log','rank','return (function(){'+code(clash)+'})()')((...args)=>results.push(args),11)
  assert.deepEqual(results[1],[11,9])
})

test('top-level imports, nested initializer commas and shorthand aliases use the linked name',()=>{
  const files={'entry.js':'import obj from "./inner";log(obj)',
    'inner.js':'import value from "./value";export default {value,other:pair(1,2)}',
    'value.js':'export default 7'}
  assert.equal(printed(files),'// value.js\nvar value_default = 7;\n\n// inner.js\nvar inner_default = { value: value_default, other: pair(1, 2) };\n\n// entry.js\nlog(inner_default);\n')
  const log=[]
  Function('log','pair',code(files))(v=>log.push(v),(a,b)=>a+b)
  assert.deepEqual(log,[{value:7,other:3}])
  assert.equal(printed({'entry.js':'import {A} from "kit";export const item=new A(1,2)'},{external:['kit']}),
    '// entry.js\nimport { A } from "kit";\nvar item = new A(1, 2);\nexport {\n  item\n};\n')
})

test('initializer reads through hoisted declarations and const writes preserve errors',async()=>{
  for(const source of ['read(); export let n=1; function read(){return n}',
    'export const n=read();function read(){return n}','let a=read();let n=3;function read(){return n}']){
    await assert.rejects(load(code({'entry.js':source})),ReferenceError)
  }
  const src='const a=f(1,2),b=3;function f(v){return v}export function write(){b=4}export {a,b}'
  assert.throws(()=>code({'entry.js':src}),/Cannot assign to "b" because it is a constant/)
  const m=await load(transformSync(src).code)
  assert.throws(()=>m.write(),TypeError)
  assert.deepEqual([m.a,m.b],[1,3])
})

test('class declarations preserve inferred names, inner references and early-read failures',async()=>{
  assert.equal(printed({'entry.js':'log(new (require("./dep").Item)())','dep.js':'class Item{} module.exports={Item}'}),
    '// dep.js\nvar require_dep = __commonJS({\n  "dep.js"(exports, module) {\n    var Item = class {\n    };\n    module.exports = { Item };\n  }\n});\n\n// entry.js\nlog(new (require_dep()).Item());\n')
  const m=await load(code({'entry.js':'export class Item{}class C{static get(){return C}}const original=C;C=null;export const ok=original.get()===original'}))
  assert.deepEqual([m.Item.name,m.ok],['Item',true])
  await assert.rejects(load(code({'entry.js':'read();class C{} function read(){return C}'})),ReferenceError)
})

test('a named self import reads its own live local after initialization',async()=>{
  const files={'entry.js':'import own from "./entry";export default 42;log(own)'}
  assert.equal(printed(files),'// entry.js\nvar entry_default = 42;\nlog(entry_default);\nexport {\n  entry_default as default\n};\n')
  const m=await load(code({'entry.js':'import {count as own} from "./entry";export let count=1;export function inc(){count++}export function get(){return own}'}))
  m.inc()
  assert.equal(m.get(),2)
  await assert.rejects(load(code({'entry.js':'import {n as earlier} from "./entry";export let n=earlier'})),ReferenceError)
})

test('a self alias cannot be captured by a parameter, a hoisted local, or a catch binding',async()=>{
  const m=await load(code({'entry.js':'import {x as own} from "./entry";export let x=4;export function set(n){x=n}export function get(x){try{throw 9}catch(x){return [own,x,(()=>{var x=8;return own})()]}}'}))
  assert.deepEqual(m.get(7),[4,9,4])
  m.set(6)
  assert.deepEqual(m.get(7),[6,9,6])
  await assert.rejects(load(code({'entry.js':'import own from "./entry";export default own'})),ReferenceError)
})

test('splitting a shared dependency with no imports preserves its emitted default binding',()=>{
  const result=buildSync(options({'a.js':'import data from "./data";send(data.value)',
    'b.js':'import data from "./data";print(data.value)','data.js':'export default {value:1}'},
    {entryPoints:['a.js','b.js'],outdir:'out',splitting:true,chunkNames:'shared'}))
  assert.equal(result.outputFiles.find(f=>f.path.endsWith('/shared.js')).text,
    '// data.js\nvar data_default = { value: 1 };\n\nexport {\n  data_default\n};\n')
})
