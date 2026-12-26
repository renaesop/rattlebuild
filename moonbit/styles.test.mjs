import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {build,context,emit} from './build.mjs'

test('shared CSS loads once and deferred CSS follows the lazy entry, in source order',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'rb-style-'))
 const css='/* 雨🌿 */ .x::after{content:"\\u2028 </style>"}'
 const files={
  'main.js':"import /* compact */ './z.css'; import './one'; import './a.css'; export const open=()=>import('./two')",
  'one.js':"import './z.css'",
  'two.js':"import './lazy.css'; import './z.css'",
  'z.css':css,'a.css':'a{}','lazy.css':'p{}','unused.css':'h1{}',
 }
 const appended=[]
 assert.equal(globalThis.document,undefined)
 try{
  const result=await build({entry:'main.js',files})
  assert.deepEqual(result.omitted,['unused.css'])
  assert.equal(result.files.find(x=>x.source==='lazy.css').initial,false)
  const {entry}=await emit(result,join(dir,'out'))
  const load=()=>import(pathToFileURL(join(dir,'out',entry)))
  globalThis.document={createElement(name){
   assert.equal(name,'style')
   return {setAttribute(k,v){assert.equal(k,'data-rattlebuild');this.source=v}}
  },head:{appendChild(tag){appended.push([tag.source,tag.textContent])}}}
  const mod=await load()
  assert.deepEqual(appended,[['z.css',css],['a.css','a{}']])
  await Promise.all([mod.open(),mod.open()])
  assert.deepEqual(appended,[['z.css',css],['a.css','a{}'],['lazy.css','p{}']])
 }finally{
  delete globalThis.document
  await rm(dir,{force:true,recursive:true})
 }
})

test('styles are safe to import without a browser and do not parse like a script',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'rb-ssr-'))
 try{
  const result=await build({entry:'app.ts',files:{'app.ts':"import './ui.css'; export const n:number=42",'ui.css':"/* import './unknown' */"}})
  const {entry}=await emit(result,join(dir,'esm'))
  assert.equal((await import(pathToFileURL(join(dir,'esm',entry)))).n,42)
 }finally{await rm(dir,{force:true,recursive:true})}
})

test('changing only the stylesheet or an alias leaves no stale CSS',async()=>{
 const run=context()
 const files={'index.js':"import 'theme'",'light.css':'body{color:red}','dark.css':'body{color:white}'}
 for(const theme of ['light.css','dark.css','light.css']){
  const config={entry:'index.js',files,imports:{theme}}
  const r=await run(config)
  assert.deepEqual(r,await build(config))
  assert.equal(r.files.length,2)
  assert.ok(r.files.find(f=>f.source===theme).code.includes(files[theme]))
  files[theme]+='/* edited */'
 }
})

test('do not silently accept CSS bindings, re-exports, dynamic imports or CSS modules',async()=>{
 const run=context()
 for(const stmt of ["import css from 'theme'","import * as sheet from 'theme'","export * from 'theme'","import('theme')"]){
  await assert.rejects(run({entry:'a.js',files:{'a.js':stmt,'b.css':''},imports:{theme:'b.css'}}),/side-effect import/)
 }
 await assert.rejects(run({entry:'a.js',files:{'a.js':"import './b.module.css'",'b.module.css':''}}),/CSS modules/)
 await assert.rejects(run({entry:'b.css',files:{'b.css':''}}),/script entry/)
 await assert.rejects(run({entry:'a.js',files:{'a.js':"import './b.css'"}}),/cannot resolve/)
})
