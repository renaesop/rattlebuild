import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { buildSync,transform,transformSync } from '../index.mjs'

const lower={supported:{'dynamic-import':false}}
const code=(src,opts=lower)=>transformSync(src,opts).code
const execute=(src,load,...args)=>Function('require','input',code(src))(load,...args)

test('engine cutoffs, Node release gaps and individual overrides select dynamic imports',async()=>{
  const expr='import("./pkg")'
  for(const target of ['es6','chrome63','node12.20','node13.2','safari11.1','ios11','firefox67','edge79','opera50']){
    assert.equal((await transform(expr,{target})).code,'import("./pkg");\n')
  }
  for(const target of ['node12.19','node13','node13.1',['node12.20','node13.1'],'chrome62','edge78','firefox66','safari11']){
    const js=(await transform(expr,{target})).code
    assert.equal(js.slice(js.indexOf('Promise.resolve')), 'Promise.resolve().then(() => __toESM(require("./pkg")));\n')
  }
  for(const target of ['chrome48','es5']){
    const js=code(expr,{target})
    assert.equal(js.slice(js.indexOf('Promise.resolve')), 'Promise.resolve().then(function() {\n  return __toESM(require("./pkg"));\n});\n')
    const min=code(expr,{target,minifyWhitespace:true})
    assert.equal(min.slice(min.indexOf('Promise.resolve')), 'Promise.resolve().then(function(){return __toESM(require("./pkg"))});\n')
    assert.doesNotMatch(min,/=>|\b(?:const|let)\b/)
  }
  assert.equal(code(expr,{target:'es5',supported:{'dynamic-import':true}}),'import("./pkg");\n')
  assert.match(code(expr,lower),/Promise\.resolve/)
})

test('compound specifiers are captured and identifier reads are deferred like esbuild',async()=>{
  const events=[]
  const obj={get path(){events.push('get');return {[Symbol.toPrimitive](hint){events.push(hint);return '../a b?p=2#frag'}}}}
  const promise=execute('return import(input.path)',name=>{events.push(name);return 42},obj)
  assert.deepEqual(events,['get','string'])
  assert.equal((await promise).default,42)
  assert.deepEqual(events,['get','string','../a b?p=2#frag'])
  const after=execute('var path="first";var p=import(path);path="second";return p',p=>p)
  assert.equal((await after).default,'second')
  const free=Function('require','input',code('var p=import(input);input="late";return p'))(p=>p,'early')
  assert.equal((await free).default,'late')
})

test('argument evaluation throws synchronously, conversion and module errors reject',async()=>{
  const failure=new Error('fixture')
  const fail=()=>{throw failure}
  assert.throws(()=>execute('return import(input())',fail,fail),e=>e===failure)
  await assert.rejects(execute('return import(input.path)',()=>0,{path:{toString:fail}}),e=>e===failure)
  await assert.rejects(execute('return import(input.path)',()=>0,{path:Symbol('file')}),TypeError)
  await assert.rejects(execute('return import("bad")',fail),e=>e===failure)
})

test('nested scopes, hashbangs, directives and generated identifiers are independent',async()=>{
  const source='#!/usr/bin/env node\n"use strict";function load(require,Promise,__toESM,__rbImport){return [this,import("./local"),import(arguments[4])]}return load(0,0,0,0,"local2")'
  const js=code(source)
  assert.match(js,/^#!\/usr\/bin\/env node\n"use strict";/)
  const [receiver,p1,p2]=Function('require',js.slice(js.indexOf('\n')+1))(id=>id)
  assert.equal(receiver,undefined)
  assert.equal((await p1).default,'./local')
  assert.equal((await p2).default,'local2')
  for(const name of ['Promise','require']){
    assert.throws(()=>code('const '+name+'=null; import("pkg")'),/shadow|binding/)
  }
  assert.equal(code('obj.import("pkg"); "import(foo)"'),'obj.import("pkg");\n"import(foo)";\n')
})

test('CommonJS namespace exposes live named reads, default and ES module interop',async()=>{
  let reads=0
  const mod={n:4,get fromGetter(){reads++;return this.n}}
  Object.defineProperty(mod,'__proto__',{value:5,enumerable:true})
  const ns=await execute('return import("dep")',()=>mod)
  assert.equal(reads,0)
  assert.equal(ns.default,mod)
  mod.n=6
  assert.equal(ns.n,6)
  assert.equal(ns.fromGetter,6)
  assert.equal(ns.__proto__,5)
  const esm={__esModule:true,default:'item'}
  assert.equal((await execute('return import("dep")',()=>esm)).default,'item')
  const node=code('return import("dep")',{...lower,sourcefile:'main.mjs'})
  assert.equal((await Function('require',node)(()=>esm)).default,esm)
})

test('standalone output formats keep native import where available and lower when requested',async()=>{
  for(const format of ['esm','iife','cjs']){
    const expr='import("dep")'
    assert.match(code(expr,{format}),/import\("dep"\)/)
    const js=code(expr,{format,target:'es5'})
    assert.doesNotMatch(js,/\bimport\(|=>/)
    const loaded=[]
    Function('require',js)(name=>loaded.push(name))
    assert.deepEqual(loaded,[])
    await Promise.resolve()
    assert.deepEqual(loaded,['dep'])
  }
  const js=code('export function load(path:string){return import(path)}',{loader:'ts',format:'cjs',target:'chrome62'})
  const api={exports:{}}
  Function('module','require',js)(api,name=>name)
  assert.equal((await api.exports.load('./data')).default,'./data')
})

test('nested imports and import option side effects cannot be silently discarded',async()=>{
  assert.throws(()=>code('import("a",side())',{target:'es5'}),/second argument/)
  for(const format of ['esm','cjs','iife']){
    assert.throws(()=>code('import("a",side())',{...lower,format}),/second argument/)
    assert.match(code('import("a",{with:{type:"json"}})',{...lower,format}),/require\("a"\)/)
  }
  assert.doesNotThrow(()=>code('with(obj){}; import("remote")'))
  assert.throws(()=>code('with(obj){import("dep")}'),/with scope/)
  const events=[]
  assert.equal((await execute('return import(import("x"))',p=>{events.push(p);return p})).default,'[object Promise]')
  assert.deepEqual(events,['x','[object Promise]'])
  assert.equal((await execute('return import((input.a,input.b),)',s=>s,{a:1,b:'second'})).default,'second')
})

test('a standalone build leaves relative resolution to the output module',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'dynamic-import-'))
  try {
    const entry=join(dir,'entry.cjs')
    writeFileSync(join(dir,'dep.cjs'),'module.exports = { local: 17 }')
    const result=buildSync({stdin:{contents:'module.exports = import("./dep.cjs")',resolveDir:dir},
      format:'cjs',bundle:false,write:false,target:'node12.19'})
    assert.equal(result.outputFiles.length,1)
    const text=result.outputFiles[0].text
    assert.match(text,/require\("\.\/dep\.cjs"\)/)
    writeFileSync(entry,text)
    const ns=await createRequire(entry)(entry)
    assert.equal(ns.local,17)
    assert.deepEqual(ns.default,{local:17})
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
})
