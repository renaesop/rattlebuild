import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {buildSync} from '../index.mjs'

const split={bundle:true,format:'esm',splitting:true,write:false,outdir:'out',metafile:true}
function materialize(t,result) {
  const dir=mkdtempSync(join(tmpdir(),'chunk-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'package.json'),'{"type":"module"}')
  for(const file of result.outputFiles){
    assert.ok(file.path.startsWith('/out/'))
    const path=join(dir,file.path.slice(5))
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,file.contents)
  }
  return file=>import(pathToFileURL(join(dir,file)))
}

test('split entry facades import the original binding and stay live across entry points',async t=>{
  const files={'a.js':'import {x,add} from "./shared";export {x as v,add}',
    'b.js':'export {x} from "./shared"','shared.js':'export let x=7;export function add(){x++}'}
  const result=buildSync({...split,files,entryPoints:['a.js','b.js'],entryNames:'[name]-[hash]',chunkNames:'parts/[hash]'})
  assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/a-FKCSYFRK.js','/out/b-6ICP2UNE.js','/out/parts/VFP5IZPL.js'])
  assert.equal(result.outputFiles[0].text,'import {\n  add,\n  x\n} from "./parts/VFP5IZPL.js";\nexport {\n  add,\n  x as v\n};\n')
  assert.equal(result.outputFiles[2].text,'// shared.js\nvar x = 7;\nfunction add() {\n  x++;\n}\n\nexport {\n  x,\n  add\n};\n')
  const outputs=result.metafile.outputs
  assert.deepEqual(outputs['out/parts/VFP5IZPL.js'],{bytes:74,imports:[],exports:['add','x'],inputs:{'shared.js':{bytesInOutput:37}}})
  assert.deepEqual(outputs['out/a-FKCSYFRK.js'].inputs,{'a.js':{bytesInOutput:0}})
  const load=materialize(t,result)
  const a=await load('a-FKCSYFRK.js'),b=await load('b-6ICP2UNE.js')
  assert.equal(b.x,7)
  a.add()
  assert.deepEqual([a.v,b.x],[8,8])
  assert.throws(()=>buildSync({...split,files:{...files,'b.js':'export {absent} from "./shared"'},entryPoints:['a.js','b.js']}),/absent/)
})

test('dynamic imports retain bare shared effects, public URLs and final byte counts',()=>{
  const files={'start.js':'import "./shared"; import("./left"); import("./right");',
    'left.js':'import "./shared"','right.js':'import "./shared"','shared.js':'console.log("shared")'}
  const result=buildSync({...split,files,entryPoints:['start.js'],publicPath:'/assets'})
  assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/start.js','/out/left-AQN6IPL3.js','/out/right-CQ6JFNHN.js','/out/chunk-XAESVBGX.js'])
  assert.equal(result.outputFiles[0].text,'import "/assets/chunk-XAESVBGX.js";\n\n// start.js\nimport("/assets/left-AQN6IPL3.js");\nimport("/assets/right-CQ6JFNHN.js");\n')
  assert.equal(result.outputFiles[1].text,'import "/assets/chunk-XAESVBGX.js";\n')
  assert.deepEqual(result.metafile.inputs['left.js'],{bytes:17,format:'esm',imports:[{kind:'import-statement',path:'shared.js',original:'./shared'}]})
  assert.deepEqual(result.metafile.outputs['out/start.js'],{entryPoint:'start.js',imports:[
    {kind:'import-statement',path:'out/chunk-XAESVBGX.js'},
    {kind:'dynamic-import',path:'out/left-AQN6IPL3.js'},
    {kind:'dynamic-import',path:'out/right-CQ6JFNHN.js'}],inputs:{'start.js':{bytesInOutput:73}},exports:[],bytes:122})
})

test('a dynamic facade over a static import shares writes, names and namespace identity',async t=>{
  const files={'entry.js':'import {n as count} from "./data";export function read(){return count}export function lazy(){return import("./data")}',
    'data.js':'export let n=4;export function change(){n=9}'}
  const result=buildSync({...split,files,entryPoints:['entry.js']})
  const load=materialize(t,result)
  const entry=await load('entry.js'),data=await entry.lazy()
  assert.deepEqual(Object.keys(data),['change','n'])
  assert.equal(data,await entry.lazy())
  assert.equal(entry.read(),4)
  data.change()
  assert.equal(entry.read(),9)
  assert.doesNotMatch(result.outputFiles[0].text,/__rb/)
})

test('a renamed import cannot capture a local parameter or an unrelated string',async t=>{
  const files={'alpha.js':'import {x as y} from "./value"; export function read(x){return [y,x,"__rb_request0()"]}',
    'beta.js':'import {x} from "./value";export {x}','value.js':'export const x=42'}
  const result=buildSync({...split,files,entryPoints:['alpha.js','beta.js']})
  const load=materialize(t,result)
  assert.deepEqual((await load('alpha.js')).read(6),[42,6,'__rb_request0()'])
})

test('unbundled templates retain the explicit directory and the input extension in the stem',()=>{
  for(const key of ['out/1.cjs','/out/out/1.cjs']){
    const r=buildSync({files:{'d.js':'console.log("hello")'},bundle:false,write:false,entryPoints:{[key]:'d.js'},
      entryNames:'entry/[dir]/[hash]-[name]',outdir:'out'})
    assert.equal(r.outputFiles[0].path,'/out/entry/out/3BAMTJ45-1.cjs.js')
  }
})

test('unbundled ESM metadata describes the emitted format and the input module separately',()=>{
  const run=code=>buildSync({files:{'in.js':code},entryPoints:['in.js'],outdir:'out',format:'esm',
    write:false,metafile:true,bundle:false}).metafile
  const esm=run('export let a=1,b=2')
  assert.equal(esm.inputs['in.js'].format,'esm')
  assert.deepEqual(esm.outputs['out/in.js'].exports,['a','b'])
  const cjs=run('module.exports={}')
  assert.equal(cjs.inputs['in.js'].format,'cjs')
  assert.deepEqual(cjs.outputs['out/in.js'].exports,['default'])
})

test('transform-only imports remain external without resolving any paths',()=>{
  const files={'main.js':'import {v} from "./d";export {v};import("pkg")'}
  const r=buildSync({files,entryPoints:['main.js'],bundle:false,format:'esm',write:false,metafile:true,outdir:'out'})
  assert.deepEqual(r.metafile.inputs['main.js'].imports,[])
  assert.deepEqual(r.metafile.outputs['out/main.js'].imports,[
    {path:'./d',kind:'import-statement',external:true},{path:'pkg',kind:'dynamic-import',external:true}])
  assert.deepEqual(r.metafile.outputs['out/main.js'].exports,['v'])
  const plain=buildSync({files:{'in.js':'module.exports=1'},entryPoints:['in.js'],bundle:false,metafile:true,write:false})
  assert.deepEqual(plain.metafile.outputs['<stdout>'].exports,[])
})

test('split path slots do not replace strings, hash directories or change lazy cycles',async t=>{
  const files={'a.js':'export function get(){return import("./pkg/index")}export const text="__rb_request0()"',
    'pkg/index.js':'export function back(){return import("../a")}export const flag=5'}
  const settings={...split,files,entryPoints:['a.js'],entryNames:'[name]-[hash]',chunkNames:'lib/name=[name]/[hash]'}
  const result=buildSync(settings)
  const [entry,lazy]=result.outputFiles
  assert.match(lazy.path,/^\/out\/lib\/name=pkg\/[A-Z2-7]{8}\.js$/)
  assert.match(entry.text,/import\("\.\/lib\/name=pkg\//)
  const a=await materialize(t,result)(entry.path.slice(5))
  assert.equal(a.text,'__rb_request0()')
  assert.equal((await a.get()).flag,5)
  assert.equal(await (await a.get()).back(),a)
  const next=buildSync({...settings,files:{...files,'pkg/index.js':'export function back(){return import("../a")}export const flag=6'}})
  assert.notEqual(next.outputFiles[0].path,entry.path)
  assert.notEqual(next.outputFiles[1].path,lazy.path)
  assert.throws(()=>buildSync({...settings,entryPoints:{'/outside/a':'a.js'}}),/Invalid output path/)
})

test('independent pairs of entry points get distinct chunks even with identical code',()=>{
  const files={'a.js':'import "./first"','b.js':'import "./first"','c.js':'import "./other"','d.js':'import "./other"',
    'first.js':'record(123)','other.js':'record(123)'}
  const {outputFiles}=buildSync({...split,files,entryPoints:['a.js','b.js','c.js','d.js'],minifyWhitespace:true})
  assert.deepEqual(outputFiles.map(f=>f.path.replace(/chunk-[A-Z2-7]+/,'chunk')),
    ['/out/a.js','/out/b.js','/out/chunk.js','/out/c.js','/out/d.js','/out/chunk.js'])
  assert.notEqual(outputFiles[2].path,outputFiles[5].path)
  assert.equal(outputFiles[2].text,'record(123);\n')
  assert.equal(outputFiles[5].text,'record(123);\n')
})
