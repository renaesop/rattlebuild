import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,build} from '../index.mjs'

function compile(files,extra={}){
  return buildSync({absWorkingDir:'/',entryPoints:['/app.js'],bundle:true,write:false,
    format:'esm',outdir:'/out',files,...extra})
}
const pkg=sideEffects=>({'/node_modules/mod/package.json':JSON.stringify({sideEffects}),
  '/node_modules/mod/index.js':'throw new Error("evaluated");exports.item=123'})
let id=0
const load=code=>import('data:text/javascript,'+encodeURIComponent(code)+'#'+ ++id)

test('unused imports can omit a package only after resolving and validating its exports',async()=>{
  for(const sideEffects of [false,[],['./other.js']]){
    for(const spec of ['{item}','* as ns','item']){
      const files={'/app.js':'import '+spec+' from "mod";console.log(42)',...pkg(sideEffects)}
      assert.equal(compile(files).outputFiles[0].text,'// app.js\nconsole.log(42);\n')
      await assert.rejects(load(compile(files,{treeShaking:false}).outputFiles[0].text),/evaluated/)
    }
    assert.throws(()=>compile({...pkg(sideEffects),'/app.js':'import {absent} from "mod"',
      '/node_modules/mod/index.js':'export const item=1'}),/Missing export/)
  }
  assert.throws(()=>compile({'/app.js':'import item from "missing"'}),/resolve/)
})

test('package sideEffects globstar, basename, question marks and literal punctuation',async()=>{
  const files={
    '/app.js':'import "mod/a";import "mod/sub/b";import "mod/sub/deep/c";import "mod/sub/add+.js";import "mod/sub/adddd.js";export const calls=globalThis.__fixtureCalls',
    '/node_modules/mod/package.json':'{"sideEffects":["./a.js","./sub/?.js","c.js","./sub/add+.js"]}',
    '/node_modules/mod/a.js':'globalThis.__fixtureCalls=["a"]',
    '/node_modules/mod/sub/b.js':'globalThis.__fixtureCalls.push("b")',
    '/node_modules/mod/sub/deep/c.js':'globalThis.__fixtureCalls.push("c")',
    '/node_modules/mod/sub/add+.js':'globalThis.__fixtureCalls.push("plus")',
    '/node_modules/mod/sub/adddd.js':'throw 1',
  }
  try{
    assert.deepEqual((await load(compile(files).outputFiles[0].text)).calls,['a','b','c','plus'])
    files['/node_modules/mod/package.json']='{"sideEffects":["**/a.js","sub/*/c.js"]}'
    assert.deepEqual((await load(compile(files).outputFiles[0].text)).calls,['a','c'])
  }finally{delete globalThis.__fixtureCalls}
})

test('unused data imports leave no emitted asset, but remain inputs in the metafile',()=>{
  for(const loader of ['file','binary','dataurl','base64','text','json']){
    const files={'/app.js':'import asset from "./asset.data";console.log(42)','/asset.data':'{"n":1}'}
    const options={loader:{'.data':loader}}
    const a=compile(files,options)
    assert.deepEqual(a.outputFiles.map(f=>f.text),['// app.js\nconsole.log(42);\n'])
    const {metafile:m,outputFiles}=compile(files,{...options,metafile:true})
    assert.deepEqual(Object.keys(m.inputs),['asset.data','app.js'])
    assert.deepEqual(Object.keys(m.outputs['out/app.js'].inputs),['app.js'])
    assert.equal(outputFiles.length,1)
  }
})

test('a binding used by one entry does not cause another entry to emit a second file',async()=>{
  const files={'/app.js':'import a from "./image.bin";export const local=1',
    '/two.js':'import asset from "./image.bin";export {asset as url}','/image.bin':Uint8Array.of(0,255)}
  const opts={loader:{'.bin':'file'},entryPoints:['/app.js','/two.js'],assetNames:'[name]'}
  const {outputFiles}=compile(files,opts)
  assert.deepEqual(outputFiles.map(f=>f.path),['/out/app.js','/out/image.bin','/out/two.js'])
  assert.deepEqual([...outputFiles[1].contents],[0,255])
  assert.equal((await load(outputFiles[0].text)).local,1)
  assert.equal((await load(outputFiles[2].text)).url,'./image.bin')
})

test('a shadow, direct eval, named re-export and ordinary side effect have distinct liveness',async()=>{
  for(const minify of [false,true]){
    const compileModule=(source,effects=false)=>load(compile({...pkg(effects),'/app.js':source},{minify}).outputFiles[0].text)
    const prefix='import {item} from "mod";'
    const m=await compileModule(prefix+'export function shadow(item){return item}')
    assert.equal(m.shadow(123),123)
    for(const src of ['eval("item")','export {item}','export const keep=()=>item','export const keep={item}']){
      await assert.rejects(compileModule(prefix+src),/evaluated/)
    }
    await assert.rejects(compileModule(prefix+'export const n=12',true),/evaluated/)
  }
})

test('a quoted import key with a space still refers to the correct getter',async()=>{
  const files={'/app.js':'import {"two words" as x,inc} from "./lib";export function read(){return x} export {inc}',
    '/lib.js':'let n=3;export {n as "two words"};export function inc(){n++}'}
  const m=await load(compile(files,{sourcemap:'external'}).outputFiles.find(f=>f.path.endsWith('.js')).text)
  assert.equal(m.read(),3)
  m.inc()
  assert.equal(m.read(),4)
})

test('plugin sideEffects false does not skip resolution or the onLoad validation path',async()=>{
  const seen=[]
  const result=await build({bundle:true,write:false,format:'esm',stdin:{contents:'import {v} from "virtual";console.log(42)'},
    plugins:[{name:'fixture',setup(api){
      api.onResolve({filter:/^virtual$/},()=>({path:'virtual',namespace:'demo',sideEffects:false}))
      api.onLoad({filter:/.*/,namespace:'demo'},({path})=>{seen.push(path);return {contents:'exports.v=1;bad()'}})
    }}]})
  assert.deepEqual(seen,['virtual'])
  assert.equal(result.warnings.length,0)
  assert.doesNotMatch(result.outputFiles[0].text,/bad\(|__rb/)
})

test('TypeScript elides unused values before resolution and preserves explicit evaluation',async()=>{
  const files={'/entry.ts':'import {unused} from "unavailable";import {x} from "./live";export {x}',
    '/live.ts':'export const x=42'}
  const opts={entryPoints:['/entry.ts']}
  for(const treeShaking of [true,false]){
    const output=compile(files,{...opts,treeShaking}).outputFiles[0]
    assert.equal((await load(output.text)).x,42)
  }
  for(const compilerOptions of [{verbatimModuleSyntax:true},{importsNotUsedAsValues:'preserve'},{preserveValueImports:true}]) {
    assert.throws(()=>compile(files,{...opts,tsconfigRaw:{compilerOptions}}),/resolve/)
  }
  assert.throws(()=>compile({...files,'/entry.ts':'import "unavailable"'},opts),/resolve/)
})

test('an unused import in a shared chunk cannot remove a live read or an asset in another entry',()=>{
  const files={'/one.js':'import unused from "./file.bin";export const a=1',
    '/two.js':'import {url} from "./shared";console.log(url)','/file.bin':'asset',
    '/shared.js':'import used from "./file.bin";export const url=used'}
  const {outputFiles}=compile(files,{entryPoints:['/one.js','/two.js'],splitting:true,
    loader:{'.bin':'file'},assetNames:'[name]'})
  assert.equal(outputFiles.filter(f=>f.path==='/out/file.bin').length,1)
  assert.doesNotMatch(outputFiles.find(f=>f.path==='/out/one.js').text,/file\.bin/)
  assert.match(outputFiles.find(f=>f.path==='/out/two.js').text,/file\.bin/)
})

test('copy keeps an import declaration while file exports the relative output URL',async()=>{
  const data=Uint8Array.of(110,0,255)
  const options={entryPoints:['/src/app.js'],outbase:'/',assetNames:'assets/[name]'}
  for(const [src,expected] of [['import logo from "../logo.raw";console.log(logo)','import logo from "../assets/logo.raw";\nconsole.log(logo);'],
    ['import "../logo.raw";console.log(42)','import "../assets/logo.raw";\nconsole.log(42);'],
    ['import data from "../logo.raw" with {type:"text"};console.log(data)','import data from "../assets/logo.raw" with { type: "text" };\nconsole.log(data);']]){
    const result=compile({'/src/app.js':src,'/logo.raw':data},{...options,loader:{'.raw':'copy'}})
    assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/assets/logo.raw','/out/src/app.js'])
    assert.deepEqual([...result.outputFiles[0].contents],[110,0,255])
    assert.equal(result.outputFiles[1].text,'// src/app.js\n'+expected+'\n')
  }
  const files={'/src/app.js':'import logo from "../logo.raw";export {logo}','/logo.raw':data}
  const {outputFiles}=compile(files,{...options,loader:{'.raw':'file'}})
  assert.deepEqual(outputFiles.map(f=>f.path),['/out/assets/logo.raw','/out/src/app.js'])
  assert.equal((await load(outputFiles[1].text)).logo,'../assets/logo.raw')
})

test('copy entry points with only an extension keep their file name and directory',()=>{
  const files={'/a/.config':'abc','/b/.ts':'42 as number'}
  const built=compile(files,{entryPoints:['/a/.config','/b/.ts'],loader:{'.config':'copy'}})
  assert.deepEqual(built.outputFiles.map(f=>f.path),['/out/a/.config','/out/b/.js'])
  assert.equal(built.outputFiles[0].text,'abc')
})

test('a copied ES module exposes named exports at run time',async()=>{
  const files={'/app.js':'import {n as value} from "./source.raw";export const answer=value','/source.raw':'export const n=27'}
  const options={loader:{'.raw':'copy'},assetNames:'[name]'}
  const built=compile(files,options)
  const js=built.outputFiles.find(f=>f.path==='/out/app.js').text
  assert.match(js,/"\.\/source\.raw"/)
  assert.equal((await load(js.replace('"./source.raw"','"data:text/javascript,export%20const%20n=27"'))).answer,27)
})

test('entry points share one copied asset without an extra JavaScript chunk',()=>{
  const files={'/a.js':'import v from "./file.bin";console.log(v)','/sub/b.js':'import v from "../file.bin";console.log(v)','/file.bin':'abc'}
  for(const splitting of [false,true]) {
    const {outputFiles,metafile}=compile(files,{entryPoints:['/a.js','/sub/b.js'],loader:{'.bin':'copy'},
      assetNames:'assets/[name]',splitting,metafile:true})
    assert.deepEqual(outputFiles.map(f=>f.path).sort(),['/out/a.js','/out/assets/file.bin','/out/sub/b.js'])
    assert.match(outputFiles.find(f=>f.path==='/out/a.js').text,/"\.\/assets\/file.bin"/)
    assert.match(outputFiles.find(f=>f.path==='/out/sub/b.js').text,/"\.\.\/assets\/file.bin"/)
    assert.deepEqual(metafile.outputs['out/assets/file.bin'],{imports:[],exports:[],inputs:{'file.bin':{bytesInOutput:3}},bytes:3})
    for(const name of ['a.js','sub/b.js']){
      const out=metafile.outputs['out/'+name]
      assert.deepEqual(Object.keys(out.inputs),[name])
      assert.deepEqual(out.imports,[{path:'out/assets/file.bin',kind:'import-statement'}])
    }
  }
})

test('pruning bare data imports does not attribute a sideEffects declaration to the plugin',async()=>{
  for(const extra of [false,true]){
    const seen=[]
    const imports='import "text";import "base64";import "binary";import "json";import "dataurl";'
    const result=await build({bundle:true,write:false,format:'esm',stdin:{contents:imports+(extra?'import "unused";':'')},
      plugins:[{name:'fixture',setup(api){
        api.onResolve({filter:/.*/},({path})=>path==='unused'?{path,namespace:'demo',sideEffects:false}:{path,namespace:'demo'})
        api.onLoad({filter:/.*/,namespace:'demo'},({path})=>{
          seen.push(path)
          return path==='unused'?{contents:'bad()'}:{contents:'[42]',loader:path}
        })
      }}]})
    assert.equal(seen.length,extra?6:5)
    assert.deepEqual(result.warnings.map(w=>[w.id,w.text]),extra?
      [['ignored-bare-import','Ignoring this import because "demo:unused" was marked as having no side effects by plugin "fixture"']]:[])
    assert.doesNotMatch(result.outputFiles[0].text,/bad\(|42/)
  }
})
