import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync} from '../index.mjs'

function opts(source,provider='export { fn as "console.log" } from "pkg"'){
  return {entryPoints:['main.js'],files:{'main.js':source,'inject.js':provider},
    inject:['./inject.js'],bundle:false,write:false,supported:{'arbitrary-module-namespace-names':false}}
}
const output=(...args)=>buildSync(opts(...args)).outputFiles[0].text

test('pass-through injection imports the original binding and does not require installing the package',()=>{
  assert.equal(output('console.log(test)'),'import { fn } from "pkg";\nfn(test);\n')
  assert.equal(output('let fn=3;console.log(fn)','export {fn as "console.log",item as value} from "pkg"'),
    'import { fn as fn2, item } from "pkg";\nlet fn = 3;\nfn2(fn);\n')
  assert.equal(output('function run(console){console.log(3)}'),
    'import { fn } from "pkg";\nfunction run(console) {\n  console.log(3);\n}\n')
  assert.throws(()=>output('console.log=1'),/Cannot assign to "console\.log"/)
  assert.throws(()=>buildSync({...opts('console.log(3)'),bundle:true}),/Could not resolve "pkg"/)
})

test('provider path redirection, live reads and unbound calls survive non-bundled injection',async()=>{
  const source='export let value=40;export function next(){if(this!==undefined)throw new Error("receiver");value++}'
  const url='data:text/javascript,'+encodeURIComponent(source)
  const options=opts('api.next();api.next();export const result=api.value',
    'export {next as "api.next",value as "api.value"} from "runtime"')
  let count=0
  const {outputFiles}=await build({...options,plugins:[{name:'redirect',setup(api){
    api.onResolve({filter:/^runtime$/},()=>{count++;return {path:url,external:true}})
    api.onLoad({filter:/^runtime$/},()=>{throw new Error('unexpected dependency load')})
  }}]})
  assert.equal(count,1)
  const m=await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))
  assert.equal(m.result,42)
})
test('pass-through injection quotes external paths and rejects malformed names',()=>{
  const code=output('console.log(1)','export {fn as "console.log"} from \'pkg"one\'')
  assert.equal(code,'import { fn } from \'pkg"one\';\nfn(1);\n')
  assert.throws(()=>output('console.log(1)','export {fn as "not a path"} from "pkg"'),/Invalid define path/)
})
