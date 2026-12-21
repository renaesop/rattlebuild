import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as api from '../index.mjs'

test('default API, namespace and plugin hosts expose the same helpers',async()=>{
  assert.equal(api.default?.default,api.default)
  assert.equal(api.default.version,api.version)
  assert.equal(api.default.transform,api.transform)
  const ctx=await api.context({plugins:[{name:'example',setup({esbuild}){
    assert.equal(esbuild.formatMessages,api.formatMessages)
    assert.equal(esbuild.analyzeMetafileSync,api.analyzeMetafileSync)
  }}]})
  await ctx.dispose()
})

test('messages use byte columns, line numbers, suggestions and notes',async()=>{
  const input=[{text:'Unknown field',pluginName:'demo',location:{file:'in.ts',line:10,column:3,length:3,
    lineText:'π bad',suggestion:'ok'},notes:[{text:'Check the spelling.'}]}]
  const result=api.formatMessages(input,{kind:'warning'})
  input[0].text='different'
  assert.deepEqual(await result,['▲ [WARNING] Unknown field [plugin demo]\n\n    in.ts:10:3:\n      10 │ π bad\n         │   ~~~\n         ╵   ok\n\n  Check the spelling.\n\n'])
  assert.deepEqual(api.formatMessagesSync([{text:'Oops',location:{file:'x.ts',line:1,column:50}}],{kind:'error'}),
    [(process.platform==='win32'?'X':'✘')+' [ERROR] Oops\n\n    x.ts:1:50:\n      1 │ \n        ╵ ^\n\n'])
  await assert.rejects(api.formatMessages([],{kind:'other'}),/kind/)
  assert.throws(()=>api.formatMessagesSync([{location:{line:'bad'}}],{kind:'error'}),/line/)
})

test('Visual Studio messages use one-based columns and a stable diagnostic code',async()=>{
  const messages=[{text:'Invalid name'},{text:'Unrecognized',id:'css-syntax-error',location:{file:'x.css',line:2,column:0}}]
  assert.deepEqual(await api.formatMessages(messages,{kind:'warning',logStyle:'visualstudio'}),
    ['esbuild: warning ES0000: Invalid name\n','x.css(2,1): warning ES0034: Unrecognized\n'])
})

test('analyzer sorts by contribution, skips source maps and traverses cycles only once',async()=>{
  const data={
    inputs:{'a.js':{imports:[{path:'b.js'}]},'b.js':{imports:[{path:'a.js'}]}},
    outputs:{'x.js':{bytes:80,entryPoint:'a.js',inputs:{'a.js':{bytesInOutput:10},'b.js':{bytesInOutput:40},'c.js':{bytesInOutput:0}}},
      'x.js.map':{bytes:2048}}
  }
  assert.equal(await api.analyzeMetafile(data),'\n  x.js     80b   100.0%\n   ├ b.js  40b    50.0%\n   └ a.js  10b    12.5%\n')
  assert.equal(api.analyzeMetafileSync(JSON.stringify(data),{verbose:true}),
    '\n  x.js ──── 80b ── 100.0%\n   ├ b.js ─ 40b ─── 50.0%\n   │  └ a.js\n   └ a.js ─ 10b ─── 12.5%\n')
  assert.equal(api.analyzeMetafileSync({outputs:{'lib.js':{bytes:1536}}}),'\n  lib.js  1.5kb  100.0%\n')
  assert.equal(api.analyzeMetafileSync('broken'),'')
  assert.throws(()=>api.analyzeMetafileSync(data,{verbose:1}),/verbose/)
})

test('a suspicious environment definition is reported once per build and can be promoted',async()=>{
  const define={'process.env.NODE_ENV':'production'}
  const options={define,files:{'a.js':'import "./b"','b.js':'show(process.env.NODE_ENV)'},entryPoints:['a.js'],bundle:true}
  for(const {warnings} of [api.transformSync('x()',{define}),await api.build(options)]) {
    assert.equal(warnings.length,1)
    assert.equal(warnings[0].id,'suspicious-define')
    assert.equal(warnings[0].location.column,34)
    assert.equal(warnings[0].location.suggestion,"'\"production\"'")
    assert.equal(warnings[0].location.lineText,"define: { 'process.env.NODE_ENV': 'production' }")
  }
  assert.deepEqual((await api.transform('x()',{define,logOverride:{'suspicious-define':'silent'}})).warnings,[])
  await assert.rejects(api.build({...options,logOverride:{'suspicious-define':'error'}}),/defined as an identifier/)
})
