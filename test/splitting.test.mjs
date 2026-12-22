import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,realpathSync,rmSync,writeFileSync,mkdirSync,readFileSync,existsSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {build,buildSync,context} from '../index.mjs'

const split={format:'esm',bundle:true,splitting:true,write:false,outdir:'dist',outExtension:{'.js':'.mjs'}}
function folder(t) {
  const path=realpathSync(mkdtempSync(join(tmpdir(),'rb-split-')))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}
async function materialize(t,result) {
  const root=folder(t)
  for(const file of result.outputFiles){
    assert.ok(file.path.startsWith('/dist/'))
    const path=join(root,file.path.slice(6))
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,file.contents)
  }
  return path=>import(pathToFileURL(join(root,path)))
}

test('split ESM loads a shared dependency once across nested entry points',async t=>{
  const files={'src/a/main.ts':'import {next} from "../counter";export const a=next()',
    'src/b/main.ts':'import {next} from "../counter";export const b=next()',
    'src/counter.ts':'let n:number=0;export function next(){return ++n}'}
  for (const minify of [false,true]) {
    const result=buildSync({...split,files,entryPoints:['src/a/main.ts','src/b/main.ts'],chunkNames:'pieces/[hash]/[name]',minify,metafile:true})
    const paths=result.outputFiles.map(x=>x.path)
    assert.deepEqual(paths.slice(0,2),['/dist/a/main.mjs','/dist/b/main.mjs'])
    assert.equal(paths.length,3)
    assert.match(paths[2],/^\/dist\/pieces\/[A-Z2-7]{8}\/chunk.mjs$/)
    assert.match(result.outputFiles[0].text,/\.\.\/pieces\//)
    const info=result.metafile.outputs['dist/a/main.mjs']
    assert.equal(info.entryPoint,'src/a/main.ts')
    assert.deepEqual(info.imports,[{path:paths[2].slice(1),kind:'import-statement'}])
    assert.deepEqual(Object.keys(info.inputs),['src/a/main.ts'])
    const load=await materialize(t,result)
    assert.equal((await load('b/main.mjs')).b,1)
    assert.equal((await load('a/main.mjs')).a,2)
  }
})

test('a dynamic import and its static dependencies stay lazy across repeated calls',async t=>{
  const files={'app.js':'import {count} from "./state"; export {count};export function load(){return import("./lazy")}',
    'lazy.ts':'import {increment} from "./state"; export const value:number=increment()',
    'state.js':'let n=0;export function increment(){return ++n}export function count(){return n}'}
  const result=await build({...split,files,entryPoints:['app.js'],metafile:true,sourcemap:'external'})
  assert.equal(result.outputFiles.filter(f=>f.path.endsWith('.mjs')).length,3)
  const open=await materialize(t,result)
  const app=await open('app.mjs')
  assert.equal(app.count(),0)
  const [a,b]=await Promise.all([app.load(),app.load()])
  assert.equal(a,b)
  assert.equal(a.value,1)
  assert.equal(app.count(),1)
  assert.deepEqual(Object.keys(a),['value'])
  assert.equal(result.metafile.outputs['dist/app.mjs'].imports.filter(i=>i.kind==='dynamic-import').length,1)
  const map=result.outputFiles.find(f=>f.path.endsWith('/app.mjs.map'))
  assert.deepEqual(JSON.parse(map.text).sources,['../app.js'])
})

test('hash propagation follows static and lazy edges and leaves an independent chunk alone',async()=>{
  const files={'start.js':'export const lazy=()=>import("./async")','async.js':'import "./dep";export const value=42',
    'dep.js':'console.log(1)','other.js':'export const value=7'}
  const settings={...split,entryPoints:['start.js','other.js'],files,entryNames:'[dir]/[name]-[hash]',chunkNames:'chunk/[name]-[hash]'}
  const first=(await build(settings)).outputFiles.map(f=>f.path)
  assert.deepEqual((await build(settings)).outputFiles.map(f=>f.path),first)
  files['dep.js']='console.log(2)'
  const second=buildSync(settings).outputFiles.map(f=>f.path)
  assert.equal(first.length,3)
  assert.notEqual(first[0],second[0])
  assert.equal(first[1],second[1])
  assert.notEqual(first[2],second[2])
  assert.match(first[0],/^\/dist\/start-[A-Z2-7]{8}\.mjs$/)
})

test('split chunks use public paths and report invalid combinations before writing',async()=>{
  const settings={...split,entryPoints:['app.js'],files:{'app.js':'export const open=()=>import("./sub")','sub.js':'export const ok=1'}}
  const result=await build({...settings,publicPath:'https://static.example/assets',chunkNames:'[name]'})
  assert.match(result.outputFiles[0].text,/import\("https:\/\/static\.example\/assets\/sub\.mjs"\)/)
  for (const bad of [{format:'cjs'},{bundle:false},{outdir:undefined},{chunkNames:'../[name]'},
      {entryNames:'/[name]'},{entryNames:'[unknown]'},{chunkNames:'[name]/../../x'}]) {
    await assert.rejects(build({...settings,...bad}),/splitting|output|outdir|template|format/i)
  }
})

test('shared chunks can import each other and a dynamic back edge terminates',async t=>{
  const files={'a.js':'import {x} from "./x"; import {y} from "./y";export const result=x()+y()',
    'b.js':'import {y} from "./y"; export const result=y()',
    'c.js':'import {x} from "./x";export const result=x()',
    'x.js':'import {y} from "./y";export function x(){return y()+1}',
    'y.js':'export function y(){return 20}'}
  const result=await build({...split,files,entryPoints:['a.js','b.js','c.js']})
  assert.equal(result.outputFiles.length,5)
  const open=await materialize(t,result)
  assert.equal((await open('a.mjs')).result,41)
  assert.equal((await open('b.mjs')).result,20)
  assert.equal((await open('c.mjs')).result,21)
  const cycle=await build({...split,files:{'a.js':'export const next=()=>import("./b")',
    'b.js':'export const back=()=>import("./a")'},entryPoints:['a.js']})
  const a=await (await materialize(t,cycle))('a.mjs')
  assert.equal(await (await a.next()).back(),a)
})

test('file rebuild keeps the last successful split output after an invalid edit',async t=>{
  const root=folder(t)
  writeFileSync(join(root,'a.js'),'export const load=()=>import("./b")')
  writeFileSync(join(root,'b.js'),'export const n=1')
  const ctx=await context({...split,write:true,absWorkingDir:root,entryPoints:['a.js']})
  try {
    await ctx.rebuild()
    const path=join(root,'dist/a.mjs')
    const before=readFileSync(path,'utf8')
    writeFileSync(join(root,'b.js'),'export const n=')
    await assert.rejects(ctx.rebuild(),/failed/)
    assert.equal(readFileSync(path,'utf8'),before)
    writeFileSync(join(root,'b.js'),'export const n=2')
    await ctx.rebuild()
    assert.notEqual(readFileSync(path,'utf8'),before)
  }finally{await ctx.dispose()}
  const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
  execFileSync(process.execPath,[cli,'a.js','--bundle','--format=esm','--splitting','--outdir=out','--chunk-names=lib/[name]','--out-extension:.js=.mjs'],{cwd:root,stdio:'pipe'})
  assert.ok(existsSync(join(root,'out/lib/b.mjs')))
  const mod=await import(pathToFileURL(join(root,'out/a.mjs')))
  assert.equal((await mod.load()).n,2)
})

test('each entry includes reachable styles and lazy entries keep their own stylesheet',async t=>{
  const files={'a.js':'import "./shared.css"; export const load=()=>import("./lazy")',
    'b.js':'import "./shared.css";export const value=2','shared.css':'p{color:red}',
    'lazy.js':'import "./lazy.css";export const value=1','lazy.css':'b{color:blue}'}
  const result=buildSync({...split,entryPoints:['a.js','b.js'],files,metafile:true,
    minifyWhitespace:true,chunkNames:'lib/[name]',outExtension:{'.js':'.mjs','.css':'.style'}})
  const outputs=Object.fromEntries(result.outputFiles.map(f=>[f.path,f.text.trim()]))
  assert.equal(outputs['/dist/a.style'],'p{color:red}b{color:blue}')
  assert.equal(outputs['/dist/b.style'],'p{color:red}')
  assert.equal(outputs['/dist/lib/lazy.style'],'b{color:blue}')
  assert.equal(Object.keys(outputs).length,6)
  assert.equal(result.metafile.outputs['dist/a.mjs'].cssBundle,'dist/a.style')
  assert.equal(result.metafile.outputs['dist/lib/lazy.mjs'].cssBundle,'dist/lib/lazy.style')
  assert.deepEqual(Object.keys(result.metafile.outputs['dist/b.style'].inputs),['shared.css'])
  const load=await materialize(t,result)
  assert.equal((await (await load('a.mjs')).load()).value,1)
})

test('changes in shared loader references invalidate hashes even when shared source is unchanged',()=>{
  const files={'a.js':'import {n} from "./shared";export const a=n','b.js':'import {n} from "./shared";export const b=n',
    'shared.js':'export const n=123','extra.js':'export const x=12'}
  const run=entryPoints=>buildSync({...split,files,entryPoints,entryNames:'[name]-[hash]'}).outputFiles
  const a=run(['a.js','b.js'])
  const b=run(['extra.js','a.js','b.js'])
  for(const prev of a) {
    const same=b.find(next=>next.path===prev.path)
    if(same) assert.equal(same.text,prev.text)
  }
})

test('split modules read current bindings, preserve receiver rules and respect inner declarations',async t=>{
  const files={'counter.js':'export let value=0;export function increment(){value++}export function receiver(){return this}',
    'first.js':'import {value, increment,receiver} from "./counter"; export function read(){increment();return {value,ok:receiver()===undefined}}',
    'second.js':'import {value} from "./counter";export function get(){return value}export function shadow(value){return {value}}'}
  for(const minify of [false,true]){
    const load=await materialize(t,buildSync({...split,files,entryPoints:['first.js','second.js'],minify}))
    const one=await load('first.mjs'),two=await load('second.mjs')
    assert.equal(two.get(),0)
    assert.deepEqual(one.read(),{value:1,ok:true})
    assert.equal(two.get(),1)
    assert.deepEqual(two.shadow(7),{value:7})
    assert.deepEqual(one.read(),{value:2,ok:true})
  }
})

test('a static import cycle can call a hoisted function before evaluation returns',async t=>{
  const files={'main.js':'import {value} from "./dep";export function early(){return 41}export const answer=value+1',
    'dep.js':'import {early} from "./main";export const value=early()'}
  const load=await materialize(t,buildSync({...split,files,entryPoints:['main.js']}))
  assert.equal((await load('main.mjs')).answer,42)
})
