import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,build} from '../index.mjs'

const project=(input,extra={})=>({files:{'entry.js':input,'one.bin':'x','d/two.bin':'y'},
  entryPoints:['entry.js'],write:false,bundle:true,format:'esm',external:['*.bin'],...extra})
const code=(input,extra)=>buildSync(project(input,extra)).outputFiles[0].text

for(const phase of ['defer','source']){
  const binding=phase==='source'?'handle':'* as handle'
  const head='import '+phase+' '+binding+' from "./one.bin"'
  const dynamic='import.'+phase
  test('preserves external '+phase+' imports and their attributes',()=>{
    const source=head+' with {type:"bytes"};console.log(handle,'+dynamic+'("./one.bin",{with:{type:"bytes"}}))'
    const actual=code(source)
    assert.equal(actual,'// entry.js\n'+head+' with { type: "bytes" };\nconsole.log(handle, '+dynamic+'("./one.bin", { with: { type: "bytes" } }));\n')
    assert.throws(()=>code(source,{format:'cjs'}),/phase|ESM|esm/)
    assert.throws(()=>code(source,{target:'es2019'}),/not available/)
    assert.throws(()=>code(source,{external:[]}),/external/)
    assert.throws(()=>code(dynamic+'("./one.bin")',{external:[]}),/external/)
  })
  test('external '+phase+' globs expand real files and preserve separate options',()=>{
    const src=head+';record(handle,'+dynamic+'(\x60./\${x}.bin\x60),'+dynamic+'(\x60./\${y}.bin\x60,{with:{type:"bytes"}}))'
    const actual=code(src)
    assert.ok(actual.includes('"./one.bin": () => '+dynamic+'("./one.bin")'))
    assert.ok(actual.includes('"./d/two.bin": () => '+dynamic+'("./d/two.bin", { with: { type: "bytes" } })'))
    assert.ok(actual.includes('globImport_bin(\x60./\${x}.bin\x60)'))
    assert.ok(actual.includes('globImport_bin2(\x60./\${y}.bin\x60)'))
    assert.doesNotMatch(actual,/__rb_request/)
    assert.equal((actual.match(/function __glob\b/g)??[]).length,1)
  })
  test('resolves static and dynamic '+phase+' edges before loading an external target',async()=>{
    const visits=[]
    const input=head+';console.log(handle,'+dynamic+'("./one.bin"))'
    const result=await build(project(input,{external:[],plugins:[{name:'assets',setup(api){
      api.onResolve({filter:/\.bin$/},args=>{
        visits.push(args.kind)
        return {path:'virtual.bin',external:true}
      })
      api.onLoad({filter:/\.bin$/},()=>{throw new Error('unexpected asset load')})
    }}]}))
    assert.deepEqual(visits,['import-statement','dynamic-import'])
    assert.ok(result.outputFiles[0].text.includes(dynamic+'("virtual.bin")'))
  })
}
test('preserves mixed phases, ordinary imports and unrelated property calls',()=>{
  const src='import source a from "./one.bin";import defer * as b from "./one.bin";import * as c from "./one.bin";use(a,b,c,api.import.source("text"))'
  assert.equal(code(src),'// entry.js\nimport source a from "./one.bin";\nimport defer * as b from "./one.bin";\nimport * as c from "./one.bin";\nuse(a, b, c, api.import.source("text"));\n')
})
