import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {SourceTextModule,createContext} from 'node:vm'
import {brotliDecompressSync,gunzipSync} from 'node:zlib'
import * as original from '../index.mjs'
import * as split from '../dist/transform/index.mjs'

const read=path=>readFileSync(new URL('../dist/transform/'+path,import.meta.url))
const js='dist/script.wasm',css='dist/css.wasm'
const style={loader:'css',minify:true}
const source='.example { color: red; }'

test('transform distribution has two validated modules and lossless HTTP encodings',()=>{
  assert.deepEqual(Object.keys(split).sort(),['rattlebuildVersion','stop','transform','transformSync','version'])
  assert.equal(split.version,original.version)
  assert.equal(split.rattlebuildVersion,original.rattlebuildVersion)
  assert.ok(!read('index.mjs').includes('rattlebuild.wasm'))
  const imports=WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(new URL('../dist/rattlebuild.wasm',import.meta.url))))
  for(const path of ['index.mjs','lazy.mjs',js,css,'full/index.mjs','full/dist/rattlebuild.wasm']) {
    const bytes=read(path)
    assert.deepEqual(gunzipSync(read(path+'.gz')),bytes)
    assert.deepEqual(brotliDecompressSync(read(path+'.br')),bytes)
    if(path.endsWith('.wasm')) {
      // File names in compiler diagnostics must not depend on mktemp.
      assert.ok(!bytes.includes('.tools/transform.'),path)
      for(const item of WebAssembly.Module.imports(new WebAssembly.Module(bytes))) {
        assert.ok(imports.some(i=>i.name===item.name && i.module===item.module && i.kind===item.kind))
      }
    }
  }
})

test('script, data, CSS and inferred loaders keep the full transform behavior',async()=>{
  for(const [input,options] of [
    ['export const v:number=42',{loader:'ts',format:'cjs',minify:true}],
    ['"use strict";export let x=1',{format:'iife',globalName:'lib.example'}],
    ['const x = <p>界</p>',{loader:'tsx',minify:true}],
    ['const foo = {x_: 1}; f(foo.x_)',{mangleProps:/_$/,minify:true}],
    ['{"__proto__":1}',{loader:'json',format:'iife',target:'es5'}],
    [new Uint8Array([0,1,255]),{loader:'binary'}],
    ['test',{loader:'text'}],
    [source,{...style,format:'iife',globalName:'safe.name'}],
    [source,{loader:'default',sourcefile:'a.module.css'}],
    [source,{loader:'global-css',preserveFormatting:true}],
    [source,{loader:'local-css',minify:true}],
    ['/*! license */ .a { padding: 0 1px 0 1px; color: blue }',{...style,legalComments:'external',lineLimit:16,sourcemap:'external'}],
  ]) {
    const expected=original.transformSync(input,options)
    assert.deepEqual(split.transformSync(input,options),expected)
    assert.deepEqual(await split.transform(input,options),expected)
  }
  for(const [input,options,error] of [
    [source,{...style,format:'iife',globalName:'lib[alert()]'},/Invalid global identifier/],
    ['let = ;',{},/Unexpected/],
    ['a'.repeat(262145),{},/256 KiB/],
    ['界'.repeat(90000),style,/256 KiB/],
  ]) {
    assert.throws(()=>split.transformSync(input,options),error)
    await assert.rejects(split.transform(input,options),error)
  }
})

// No Node globals in this realm. Resolve the actual ESM's relative URLs,
// without granting the test compiler filesystem or network access.
async function browser(load,file='index.mjs') {
  const base='https://example.invalid/nested/'
  const requests=[]
  const fetch=async url=>{
    assert.ok([base+css,base+js,base+'full/dist/rattlebuild.wasm'].includes(url.href))
    const path=url.href.slice(base.length)
    requests.push(path)
    const response=await load?.(path)
    return response??{ok:true,arrayBuffer:()=>read(path)}
  }
  const context=createContext({WebAssembly,URL,TextEncoder,TextDecoder,fetch,atob,btoa,console,setTimeout,clearTimeout,setInterval,clearInterval})
  let graph
  async function moduleAt(path) {
    const entry=new SourceTextModule(read(path).toString(),{
      context,
      initializeImportMeta(meta){meta.url=base+path},
      importModuleDynamically(specifier) {
        assert.equal(specifier,'./full/index.mjs')
        if(!graph) {
          requests.push('full/index.mjs')
          graph=moduleAt('full/index.mjs')
        }
        return graph
      },
    })
    await entry.link(()=>assert.fail('Unexpected static dependency'))
    await entry.evaluate()
    return entry
  }
  const entry=await moduleAt(file)
  return {api:entry.namespace,requests}
}

test('no eager download, one request per profile, and synchronous warmup is per profile',async()=>{
  const {api,requests}=await browser()
  assert.deepEqual(requests,[])
  assert.throws(()=>api.transformSync('x'),/async/)
  const opts={loader:'default',sourcefile:'sample.css'}
  const first=api.transform(source,opts)
  opts.sourcefile='sample.js'
  const second=api.transform(source,style)
  await Promise.all([first,second])
  assert.deepEqual(requests,[css])
  assert.equal(api.transformSync(source,style).code,(await second).code)
  assert.throws(()=>api.transformSync('x'),/async/)
  await Promise.all([api.transform('x'),api.transform('let x:number=1',{loader:'ts'})])
  assert.deepEqual(requests,[css,js])
  assert.match(api.transformSync('x').code,/x/)
  api.stop()
  assert.throws(()=>api.transformSync(source,style),/async/)
  assert.throws(()=>api.transformSync('x'),/async/)
})

test('globalName loads the script validator, and failed loads can be retried independently',async()=>{
  let fail=true
  const {api,requests}=await browser(path=>{
    if(path===js && fail) return {ok:false,status:503}
  })
  const options={...style,format:'iife',globalName:'app'}
  await api.transform(source,style)
  await assert.rejects(api.transform(source,options),/503/)
  fail=false
  await api.transform(source,options)
  assert.deepEqual(requests,[css,js,js])
  assert.throws(()=>api.transformSync(source,{...options,globalName:'invalid()'}),/Invalid global identifier/)
})

test('stop during a request discards the old result without cancelling the caller',async()=>{
  let resume
  const pending=new Promise(resolve=>{resume=resolve})
  const {api,requests}=await browser(()=>pending)
  const task=api.transform(source,style)
  api.stop()
  resume()
  await task
  assert.throws(()=>api.transformSync(source,style),/async/)
  await api.transform(source,style)
  assert.deepEqual(requests,[css,css])
})

test('mixed entry loads the graph only on build, then reuses the full compiler',async()=>{
  const {api,requests}=await browser(undefined,'lazy.mjs')
  assert.equal(api.default.build,api.build)
  const result=await api.transform('',{define:{'process.env.NODE_ENV':'production'}})
  assert.match((await api.formatMessages(result.warnings,{kind:'warning'}))[0],/production/)
  assert.deepEqual(requests,[js])
  const options={bundle:true,entryPoints:['a.js'],files:{'a.js':'export const fixed=42'},write:false,format:'esm'}
  assert.throws(()=>api.buildSync(options),/async/)
  const task=api.build(options)
  options.files['a.js']='throw 0'
  const built=await task
  assert.match(built.outputFiles[0].text,/42/)
  assert.deepEqual(requests,[js,'full/index.mjs','full/dist/rattlebuild.wasm'])
  assert.match(api.buildSync(options).outputFiles[0].text,/throw/)
  assert.match(api.transformSync(source,style).code,/red/)
  assert.equal(requests.length,3)
  api.stop()
  assert.throws(()=>api.transformSync(source,style),/async/)
  assert.throws(()=>api.buildSync(options),/async/)
})

test('stopping a pending import does not rewarm the entry and contexts retain plugins',async()=>{
  const {api,requests}=await browser(undefined,'lazy.mjs')
  const options={entryPoints:['a.js'],files:{'a.js':'export const value=42'},write:false,bundle:true}
  const job=api.build(options)
  api.stop()
  await job
  assert.throws(()=>api.buildSync(options),/async/)
  let runs=0
  const ctx=await api.context({...options,plugins:[{name:'count',setup(build){build.onStart(()=>{runs++})}}]})
  try {await ctx.rebuild()} finally {await ctx.dispose()}
  assert.equal(runs,1)
  assert.deepEqual(requests,['full/index.mjs','full/dist/rattlebuild.wasm','full/dist/rattlebuild.wasm'])
})

test('the full browser entry accepts a trusted Wasm module and retries failed initialization',async()=>{
  let fail=true
  const {api,requests}=await browser(()=>{
    if(fail) throw new Error('unavailable')
  },'full/index.mjs')
  assert.throws(()=>api.initialize({}),/Must provide either/)
  const wasmURL=new URL('https://example.invalid/nested/full/dist/rattlebuild.wasm')
  assert.throws(()=>api.initialize({wasmURL,worker:true}),/worker: false/)
  await assert.rejects(api.initialize({wasmURL}),/unavailable/)
  fail=false
  const ready=api.initialize({wasmURL:wasmURL.href,worker:false})
  assert.throws(()=>api.initialize({wasmURL}),/more than once/)
  await ready
  assert.equal(api.transformSync('1+2').code,'1 + 2;\n')
  await api.stop()
  const module=await WebAssembly.compile(read('full/dist/rattlebuild.wasm'))
  await api.initialize({wasmModule:module})
  assert.equal(api.transformSync('3+4').code,'3 + 4;\n')
  assert.deepEqual(requests,['full/dist/rattlebuild.wasm','full/dist/rattlebuild.wasm'])
})
