import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

function files(source,data,options={}) {
  return {entryPoints:['app.js'],files:{'app.js':source,...data},
    bundle:true,write:false,format:'esm',...options}
}
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))
const output=o=>buildSync(o).outputFiles[0].text

test('a bracket read prunes unused JSON while a captured namespace shares its values',async()=>{
  const o=files('import * as one from "./one.json";import * as two from "./two.json";'+
    'export const selected=[one["part-id"],two]',{
      'one.json':'{"part-id":{"a":1},"omit":"UNUSED_MARKER"}',
      'two.json':'{"part-id":{"a":2},"part_id":3,"default":4,"__proto__":{"a":5}}',
    })
  for(const minify of [false,true]){
    const code=output({...o,minify})
    assert.doesNotMatch(code,/UNUSED_MARKER/)
    const {selected:[part,ns]}=await load(code)
    assert.deepEqual(part,{a:1})
    assert.equal(ns['part-id'],ns.default['part-id'])
    assert.deepEqual(ns['part-id'],{a:2})
    assert.equal(ns.part_id,3)
    assert.equal(ns.default.default,4)
    assert.equal(ns.__proto__,ns.default.__proto__)
    assert.equal(Object.getPrototypeOf(ns.default),Object.prototype)
    ns.default['part-id']=42
    assert.deepEqual(ns['part-id'],{a:2})
  }
})

test('JSON object layout follows the source and preserves ordinary prototype keys',async()=>{
  const source='import data from "./icons.json"; export {data}'
  const input='{\n  "size": 4,\n  "\\u005f_proto__": { "entry": 9 }\n}'
  const o=files(source,{'icons.json':input})
  const code=output(o)
  assert.match(code,/var icons_default = \{\n  size: 4,\n  \["__proto__"\]: \{ entry: 9 \}\n\};/)
  const {data}=await load(code)
  assert.equal(Object.getPrototypeOf(data),Object.prototype)
  assert.ok(Object.hasOwn(data,'__proto__'))
  assert.deepEqual(data.__proto__,{entry:9})
  const legacy=output({...o,target:'es5'})
  assert.doesNotMatch(legacy,/\["__proto__"\]\s*:/)
  const m=await load(legacy)
  assert.equal(Object.getPrototypeOf(m.data),Object.prototype)
  assert.deepEqual(m.data.__proto__,{entry:9})
})

test('standalone JSON IIFEs publish a value only for named globals and keep runtime helpers',()=>{
  const input='{"color-id":123,"__proto__":{"own":true}}'
  const o={files:{'icons.json':input},entryPoints:['icons.json'],bundle:false,format:'iife',write:false}
  const printed=printBundle(o).outputFiles[0].text
  assert.match(printed,/var require_icons = __commonJS\(\{/)
  assert.match(printed,/"icons.json"\(exports, module\)/)
  assert.doesNotMatch(printed,/var __commonJS/)
  assert.equal(Function('return '+output(o))(),undefined)
  for(const options of [{},{minify:true},{target:'es5'}]){
    const {code}=transformSync(input,{...options,loader:'json',format:'iife',sourcefile:'icons.json',globalName:'icons'})
    if(options.target==='es5') assert.doesNotMatch(code,/\["__proto__"\]\s*:/)
    const obj=Function(code+'\nreturn icons')()
    assert.equal(obj['color-id'],123)
    assert.equal(Object.getPrototypeOf(obj),Object.prototype)
    assert.deepEqual(obj.__proto__,{own:true})
  }
  assert.throws(()=>transformSync('{"key":}',{loader:'json',format:'iife'}),SyntaxError)
})

test('separate required and imported JSON keep distinct values and prune unused exports',async()=>{
  const o=files('const a=require("./a.json");import {if as flag} from "./b.json";export const pair=[a,flag]',{
    'a.json':'{"enabled":true}', 'b.json':'{"if":"old","\\u0069f":"last","omit":"UNUSED_MARKER"}',
  })
  const code=output(o)
  assert.match(code,/var require_a = __commonJS\(/)
  assert.doesNotMatch(code,/UNUSED_MARKER/)
  assert.deepEqual((await load(code)).pair,[{enabled:true},'last'])
})

test('JSON aliases respect shadowing, dynamic reads and ASCII output',async()=>{
  const input='{"x-y":1,"x_y":2,"π":3,"a.b":4,"__proto__":5,"":6,"a=b":7,"🚀":8}'
  const o=files('import * as ns from "./symbols.json"; import {x_y} from "./symbols.json";'+
    'function shadow(ns){return ns["x-y"]} export const selected=[ns["x-y"],x_y,shadow({"x-y":44})];'+
    'export function read(key){return ns[key]}',{'symbols.json':input},{charset:'ascii'})
  const code=output(o)
  assert.doesNotMatch(code,/[^\x00-\x7f]/)
  const m=await load(code)
  assert.deepEqual(m.selected,[1,2,44])
  assert.deepEqual(['π','a.b','__proto__','','a=b','🚀'].map(m.read),[3,4,5,6,7,8])
  const standalone=transformSync(input,{loader:'json',format:'iife',globalName:'data',sourcefile:'π.json',charset:'ascii'})
  assert.doesNotMatch(standalone.code,/[^\x00-\x7f]/)
  assert.equal(Function(standalone.code+'\nreturn data["π"]')(),3)
})

test('an ES5 JSON global does not shadow the decoder used for prototype keys',()=>{
  const {code}=transformSync('{"__proto__":{"n":4}}',{loader:'json',format:'iife',target:'es5',globalName:'JSON'})
  assert.doesNotMatch(code,/\["__proto__"\]\s*:/)
  const obj=Function('"use strict";'+code+'\nreturn JSON')()
  assert.equal(Object.getPrototypeOf(obj),Object.prototype)
  assert.ok(Object.hasOwn(obj,'__proto__'))
  assert.deepEqual(obj.__proto__,{n:4})
})
