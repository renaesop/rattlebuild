import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'

function options(files,extra={}) {
  return {files,entryPoints:['src/index.js'],outdir:'out',format:'esm',outExtension:{'.js':'.mjs'},
    write:false,bundle:true,...extra}
}

function emit(t,files,extra){
  const {outputFiles,metafile}=buildSync(options(files,extra))
  const dir=mkdtempSync(join(tmpdir(),'rb-lazy-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of outputFiles){
    assert.match(file.path,/^\/out\/[\w./-]+\.mjs$/)
    const path=join(dir,file.path.slice(5))
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,file.contents)
  }
  return {metafile,outputFiles,open:()=>import(pathToFileURL(join(dir,'index.mjs')))}
}

const cycle={
  'src/index.js':'export * from "./count";export * from "./read"',
  'src/count.js':'export let value=1;export function next(){value++}',
  'src/read.js':'export const read=async()=> (await import(".")).value;export const load=()=>import(".")'
}

for(const splitting of [true,false])test('an entry and its recursive dynamic imports share live re-exports, splitting '+splitting,async t=>{
  const result=emit(t,cycle,{splitting})
  assert.equal(result.outputFiles.length,1)
  const main=await result.open()
  const [a,b]=await Promise.all([main.load(),main.load()])
  assert.equal(a,b)
  if(splitting)assert.equal(main,a)
  a.next()
  assert.equal(main.value,2)
  main.next()
  assert.equal(a.value,3)
  assert.equal(await b.read(),3)
  assert.throws(()=>{a.value=0},TypeError)
})

test('lazy requests in separate source files use distinct path slots after sorting and minification',async t=>{
  const files={
    'src/index.js':'export * from "./one";export * from "./two"',
    'src/one.js':'export function runA(){return import("./data/a")}export const self=()=>import(".")',
    'src/two.js':'export const runB=async()=> (await import("./data/b")).b',
    'src/data/a.js':'export const a=4',
    'src/data/b.js':'export const b=8'
  }
  for(const minify of [false,true]){
    const result=emit(t,files,{splitting:true,minify,metafile:true,chunkNames:'lib/[name]-[hash]'})
    const main=await result.open()
    assert.equal(main,await main.self())
    assert.equal((await main.runA()).a,4)
    assert.equal(await main.runB(),8)
    assert.equal(result.outputFiles.length,3)
    assert.equal(result.metafile.outputs['out/index.mjs'].imports.length,3)
  }
})

test('split importer emits the self reference and keeps source attribution',()=>{
  const result=buildSync(options({
    'src/index.js':'export * from "./state";export * from "./read"',
    'src/state.js':'export const value=8',
    'src/read.js':'export const read=async()=> (await import(".")).value'
  },{splitting:true,metafile:true}))
  assert.equal(result.outputFiles[0].text,'// src/state.js\nvar value = 8;\n\n// src/read.js\nvar read = async () => (await import("./index.mjs")).value;\nexport {\n  read,\n  value\n};\n')
  assert.equal(result.metafile.outputs['out/index.mjs'].inputs['src/state.js'].bytesInOutput,15)
})

test('an imported module cannot replace a free name in another unit',async t=>{
  const main=await emit(t,{
    'src/index.js':'export * from "./one";export * from "./two"',
    'src/one.js':'export const privateName=2',
    'src/two.js':'export const check=()=>[typeof privateName,import(".")]'
  },{splitting:true}).open()
  const [type,promise]=main.check()
  assert.equal(type,'undefined')
  assert.equal((await promise).privateName,2)
})

test('a dynamic module graph with await keeps its completion and rejection across callers',async t=>{
  const result=emit(t,{
    'src/index.js':'export const run=()=>import("./worker");export const bad=()=>import("./bad")',
    'src/worker.js':'export const x=await Promise.resolve(10)',
    'src/bad.js':'await Promise.reject(new Error("stop"))'
  })
  const main=await result.open()
  const [one,two]=await Promise.all([main.run(),main.run()])
  assert.equal(one,two)
  assert.equal(one.x,10)
  const [a,b]=await Promise.allSettled([main.bad(),main.bad()])
  assert.equal(a.status,'rejected')
  assert.equal(a.reason.message,'stop')
  assert.equal(a.reason,b.reason)
})

test('deferred async initialization waits for its static dependency and never substitutes a require',()=>{
  const text=printBundle(options({
    'src/index.js':'import("./worker");await 1',
    'src/worker.js':'import "./setup";await 2',
    'src/setup.js':'await 3'
  })).outputFiles[0].text
  assert.match(text,/var init_setup = __esm\(\{\n  async "src\/setup.js"\(\) \{\n    await 3;/)
  assert.match(text,/async "src\/worker.js"\(\) \{\n    await init_setup\(\);\n    await 2;/)
  assert.doesNotMatch(text,/\brequire\(/)
})

test('a dynamic reference back to the entry uses the host namespace across build options',async t=>{
  for(const splitting of [true,false]) for(const flags of [
    {},{minify:true},{minifyIdentifiers:true},{minifyWhitespace:true},{keepNames:true},{metafile:true}
  ]){
    const {open,metafile,outputFiles}=emit(t,cycle,{...flags,splitting})
    const main=await open()
    main.next()
    assert.equal(await main.load(),main)
    assert.equal(main.value,2)
    assert.equal(await main.read(),2)
    if(flags.metafile){
      const entry=metafile.outputs['out/index.mjs']
      assert.deepEqual(entry.exports,['load','next','read','value'])
      assert.ok(entry.inputs['src/count.js'].bytesInOutput>0)
      assert.deepEqual(Object.keys(entry.inputs).sort(),['src/count.js','src/index.js','src/read.js'])
      assert.equal(entry.bytes,outputFiles[0].contents.length)
    }
  }
})

test('async dependency chains wait before use and cache the thrown object',async t=>{
  const log=[]
  globalThis.order69=log
  t.after(()=>delete globalThis.order69)
  let load
  globalThis.register69=fn=>{load=fn}
  t.after(()=>delete globalThis.register69)
  const {open,outputFiles}=emit(t,{
    'src/index.js':'register69(()=>import("./late"));await 0',
    'src/late.js':'import "./early";globalThis.order69.push(3)',
    'src/early.js':'globalThis.order69.push(1);await 0;globalThis.order69.push(2);throw new Error("inner")'
  })
  assert.match(outputFiles[0].text,/async "src\/late\.js"\(\) \{\s*await init_early\(\);/)
  await open()
  assert.deepEqual(log,[])
  const a=load(),b=load()
  assert.deepEqual(log,[])
  const errors=await Promise.allSettled([a,b])
  assert.equal(errors[0].status,'rejected')
  assert.equal(errors[0].reason.message,'inner')
  assert.equal(errors[0].reason,errors[1].reason)
  await assert.rejects(load(),e=>e===errors[0].reason)
  assert.deepEqual(log,[1,2])
})

for(const esm of [false,true])test('nested require stack frames identify the source and loader for '+(esm?'ESM':'CommonJS'),()=>{
  const lead=esm?'export let label = "ready";':''
  const files={
    'src/index.js':'try{require("./start")}catch(e){report(e)}',
    'src/start.ts':lead+'require("./lib")',
    'src/lib.ts':lead+'throw new Error(__init + "/" + __require)'
  }
  const output=buildSync(options(files,{format:'iife'})).outputFiles[0]
  let error
  Function('report','__init','__require',output.text)(e=>error=e,'local','name')
  assert.equal(error.message,'local/name')
  assert.match(error.stack,esm?/\bat __init\b/:/\bat __require\b/)
  assert.match(error.stack,/\bat src\/start\.ts\b/)
  assert.match(error.stack,/\bat src\/lib\.ts\b/)
})

test('a recursive single-file import does not need an output directory',async()=>{
  for(const minify of [false,true]) for(const outfile of [undefined,'dist/module.mjs']){
    const files={'app.js':'export default 42;export async function read(){return (await import("./app")).default}'}
    const {outputFiles}=buildSync({files,entryPoints:['app.js'],write:false,bundle:true,format:'esm',outfile,minify})
    assert.equal(outputFiles[0].path,outfile?'/dist/module.mjs':'<stdout>')
    const value=await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))
    assert.equal(await value.read(),42)
  }
})

test('identifier minification omits source labels from nested require stacks',()=>{
  for(const lead of ['','export const x = 1;']){
    const files={
      'src/index.js':'try{require("./entry")}catch(e){send(e)}',
      'src/entry.ts':lead+'require("./leaf")',
      'src/leaf.ts':lead+'throw Error("nested")'
    }
    const out=buildSync(options(files,{minifyIdentifiers:true,format:'iife'})).outputFiles[0]
    let failure
    Function('send',out.text)(e=>failure=e)
    assert.equal(failure.message,'nested')
    assert.doesNotMatch(failure.stack,/\bat (?:__require|__init|src\/entry\.ts|src\/leaf\.ts)\b/)
  }
})
