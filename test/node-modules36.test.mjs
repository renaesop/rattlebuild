import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {build,buildSync} from '../index.mjs'

const options={bundle:true,write:false,platform:'node',format:'esm'}
function compile(contents,opts={}) {
  return buildSync({...options,stdin:{contents},...opts}).outputFiles[0].text
}
test('node: support follows the emitted import or require and every targeted release line',()=>{
  const source='import {join} from "node:path";use(join)'
  const yes='// <stdin>\nimport { join } from "node:path";\nuse(join);\n'
  const no='// <stdin>\nimport { join } from "path";\nuse(join);\n'
  for(const target of ['node12.20','node12.99','node14.13.1','node15',['node18','es6']]) assert.equal(compile(source,{target}),yes)
  for(const target of ['node12.19','node13.2','node14.13.0',['node12.20','node13']]) assert.equal(compile(source,{target}),no)
  assert.equal(compile(source,{target:'node10',supported:{'node-colon-prefix-import':true}}),yes)
  assert.equal(compile(source,{supported:{'node-colon-prefix-import':false}}),no)
  const calls='require("node:path");require.resolve("node:path")'
  for(const target of ['node14.17','node15.99',['node14.18','node15']]) {
    assert.equal(compile(calls,{format:'cjs',target}),'// <stdin>\nrequire("path");\nrequire.resolve("path");\n')
  }
  assert.equal(compile(calls,{format:'cjs',target:'node14.18'}),'// <stdin>\nrequire("node:path");\nrequire.resolve("node:path");\n')
})
test('known built-ins can be dropped, unknown names and prefix-only modules must stay distinct',()=>{
  assert.equal(compile('import "node:path";import "fs";import "node:fictional";import "node:test"'),
    '// <stdin>\nimport "node:fictional";\nimport "node:test";\n')
  assert.equal(compile('import "readline/promises";import "inspector/promises"'),'')
  assert.equal(compile('import "node:fs/promises"',{treeShaking:false}),'// <stdin>\nimport "node:fs/promises";\n')
  assert.match(compile('require("node:test")',{format:'cjs',target:'node14'}),/require\("node:test"\)/)
  assert.throws(()=>compile('import "node:fs"',{platform:'browser'}),/Could not resolve/)
})
test('rewrites affect requests and metadata but not shadowed calls, properties or strings',()=>{
  const code=compile('function other(require){return require("node:path")} send([other(s=>s), "node:path", require("node:path")])',
    {format:'cjs',target:'node14'})
  let actual
  Function('require','send',code)(x=>'load:'+x,v=>actual=v)
  assert.deepEqual(actual,['node:path','node:path','load:path'])
  const {metafile}=buildSync({...options,metafile:true,stdin:{contents:'import fs from "node:fs"; use(fs); require("node:fs")'},target:'node14.13.1'})
  assert.deepEqual(metafile.inputs['<stdin>'].imports,[
    {path:'node:fs',kind:'import-statement',external:true},
    {path:'fs',kind:'require-call',external:true},
  ])
})
test('plugin resolution sees the source specifier and owns its explicit external path',async()=>{
  const seen=[]
  const r=await build({...options,target:'node12',stdin:{contents:'import p from "node:path";send(p)'},
    plugins:[{name:'custom',setup(api){
      api.onResolve({filter:/^node:/},args=>{
        seen.push([args.path,args.kind])
        return {path:'node:fs',external:true}
      })
    }}]})
  assert.deepEqual(seen,[['node:path','import-statement']])
  assert.match(r.outputFiles[0].text,/import p from "node:fs"/)
})
test('external calls lower inside a mixed dependency graph with deferred load and rejection',async()=>{
  const files={'a.js':'import {load} from "./dep";module.exports=load',
    'dep.js':'export function load(){return import("node:path")}'}
  const text=buildSync({...options,files,entryPoints:['a.js'],format:'cjs',target:'node12.19'}).outputFiles[0].text
  assert.doesNotMatch(text,/\bimport\s*\(/)
  const requests=[],module={exports:{}}
  const failure=new Error('fixture')
  Function('module','exports','require',text)(module,module.exports,name=>{
    requests.push(name)
    if(requests.length===1)throw failure
    return {name}
  })
  const p=module.exports()
  assert.deepEqual(requests,[])
  await assert.rejects(p,e=>e===failure)
  const ns=await module.exports()
  assert.equal(ns.default.name,'path')
  assert.deepEqual(requests,['path','path'])
})
test('a CommonJS external import keeps live values and unbound calls',()=>{
  const text=compile('import fn, {value} from "node:events"; fn(); send({value})',
    {format:'cjs',target:'node14.17'})
  const received=[]
  function fn(){'use strict';received.push(this);fn.value=2}
  fn.value=1
  Function('require','send',text)(name=>{assert.equal(name,'events');return fn},item=>received.push(item))
  assert.deepEqual(received,[undefined,{value:2}])
})
test('a native dynamic import is lowered only for targets without support',()=>{
  const source='import p from "node:path";import("node:path");send(p)'
  assert.equal(compile(source,{target:'node14.13'}),'// <stdin>\nimport p from "path";\nimport("path");\nsend(p);\n')
  const code=compile(source,{target:'node13'})
  assert.doesNotMatch(code,/\bimport\(/)
  assert.match(code,/Promise\.resolve\(\)\.then\(\(\) => __toESM\(__require\("path"\)\)\);/)
  assert.match(compile(source,{target:'node13',supported:{'dynamic-import':true}}),/import\("path"\)/)
})

test('bundled dynamic expressions capture one immediate string and defer the external load',async()=>{
  const code=compile('module.exports=function(path,Promise,require){return import(path)}',{format:'cjs',target:'node12.19'})
  assert.doesNotMatch(code,/\bimport\s*\(/)
  const events=[],module={exports:{}}
  Function('module','require',code)(module,id=>{events.push(id);return id})
  const promise=module.exports({[Symbol.toPrimitive](hint){events.push(hint);return 'virtual'}})
  assert.deepEqual(events,['string'])
  assert.equal((await promise).default,'virtual')
  await assert.rejects(module.exports(Symbol('bad')),TypeError)
  assert.deepEqual(events,['string','virtual'])
  assert.throws(()=>compile('import(x, options())',{format:'cjs',target:'node13'}),/second argument/)
})
test('linked static and dynamic loads use separate evaluation points and preserve property receivers',async()=>{
  const effects=[],exports={}
  const module={exports}
  const code=compile('import {join} from "node:path"; exports.go = (key)=>[join("a","b"),import(key)]',
    {format:'cjs',supported:{'dynamic-import':false}})
  Function('exports','module','require',code)(exports,module,k=>{
    effects.push(k)
    return {join(a,b){return a+b},k}
  })
  assert.deepEqual(effects,['node:path'])
  const [s,p]=module.exports.go('side')
  assert.equal(s,'ab')
  assert.deepEqual(effects,['node:path'])
  assert.equal((await p).k,'side')
  assert.deepEqual(effects,['node:path','side'])
})

test('ESM output in Node loads and resolves built-ins relative to the output file',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'rb-esm-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'entry.mjs')
  const src='import fs from "node:fs"; export const equal=require("node:fs")===fs;'+
    'export const id=require.resolve("node:fs"); export const read=x=>import(x);'+
    'export const load=()=>import("node:path")'
  const code=compile(src,{target:'node13'})
  assert.doesNotMatch(code,/\bimport\s*\(/)
  writeFileSync(file,code)
  writeFileSync(join(dir,'value.cjs'),'module.exports={answer:42}')
  const result=await import(pathToFileURL(file))
  assert.equal(result.equal,true)
  assert.equal(result.id,'fs')
  assert.equal((await result.read('./value.cjs')).answer,42)
  assert.equal((await result.load()).basename('a/b.js'),'b.js')
  await assert.rejects(result.read('./no-file.cjs'),{code:'MODULE_NOT_FOUND'})
})
test('the external linker keeps generated names separate from user names',async()=>{
  const src='import fn from "node:events";import("node:path");fn(__toESM,import_node_events,"__rb_request0()");'
  const code=compile(src,{format:'cjs',target:'node13'})
  const values=[]
  Function('require','__toESM','import_node_events',code)(name=>{
    values.push(name)
    return (...args)=>values.push(args)
  },41,42)
  assert.deepEqual(values,['events',[41,42,'__rb_request0()']])
  await Promise.resolve()
  assert.deepEqual(values,['events',[41,42,'__rb_request0()'],'path'])
})

test('lowered dynamic imports use the loader prefix support even in an ESM output file',()=>{
  const source='import path from "node:path"; send(path,import("node:path"))'
  const supported={'dynamic-import':false}
  const text=compile(source,{target:'node14.17',supported})
  assert.match(text,/import path from "node:path"/)
  assert.match(text,/__require\("path"\)/)
  const same=compile(source,{target:'node14.17',supported:{...supported,'node-colon-prefix-require':true}})
  assert.match(same,/__require\("node:path"\)/)
})

test('lowered JSON loads keep attributes for resolution and omit attribute syntax in require calls',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'rb-json-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'data.json'),'{"value":42}')
  for(const key of ['with','assert']) {
    const entry=join(dir,key+'.mjs')
    const seen=[]
    const result=await build({...options,
      stdin:{contents:'export const read=()=>import("./data.json",{'+key+':{type:"json"}})',resolveDir:dir},
      supported:{'dynamic-import':false,'import-attributes':true,'import-assertions':true},
      plugins:[{name:'json',setup(api){
        api.onResolve({filter:/data\.json$/},args=>{
          seen.push([args.kind,args.path,{...args.with}])
          return {external:true}
        })
      }}]})
    assert.deepEqual(seen,[['dynamic-import','./data.json',key==='with'?{type:'json'}:{}]])
    writeFileSync(entry,result.outputFiles[0].text)
    const {read}=await import(pathToFileURL(entry))
    assert.deepEqual((await read()).default,{value:42})
  }
})
