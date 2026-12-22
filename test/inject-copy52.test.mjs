import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,build,context} from '../index.mjs'

const asset="trace('provider')"
function options(extra={}){
 return {files:{'/src/app.ts':"trace('app')",'/src/start.js':asset},
   absWorkingDir:'/',entryPoints:['/src/app.ts'],inject:['/src/start.js'],assetNames:'static/[name]',
   outdir:'/out',loader:{'.js':'copy'},write:false,bundle:true,format:'esm',...extra}
}
test('a copied inject file has its original bytes and a side effect import',()=>{
 const {outputFiles,metafile}=buildSync(options({metafile:true}))
 assert.deepEqual(outputFiles.map(f=>f.path),['/out/static/start.js','/out/app.js'])
 assert.equal(outputFiles[0].text,asset)
 assert.equal(outputFiles[1].text,'// src/app.ts\nimport "./static/start.js";\ntrace("app");\n')
 assert.deepEqual(metafile.outputs['out/app.js'].imports,[{path:'out/static/start.js',kind:'import-statement'}])
})
test('a copied inject file keeps its side effects when input names are repeated',()=>{
 const {outputFiles}=buildSync(options({inject:['/src/start.js','/src/start.js'],format:'cjs'}))
 const events=[]
 Function('require','trace',outputFiles[1].text)(x=>events.push(x),x=>events.push(x))
 assert.deepEqual(events,['./static/start.js','app'])
})
test('copy injection honours public path, nested outputs and module caches',async()=>{
 const seen=[]
 const {outputFiles}=await build(options({entryPoints:['/src/app.ts','/src/more.ts'],
   files:{'/src/app.ts':"trace('app')",'/src/more.ts':'trace(2)','/src/start.js':asset},
   entryNames:'scripts/[name]',publicPath:'/assets',plugins:[{name:'observe',setup(api){
   api.onLoad({filter:/start\.js$/},args=>{seen.push(args.path)})
 }}]}))
 assert.deepEqual(seen,['/src/start.js'])
 assert.deepEqual(outputFiles.map(f=>f.path),['/out/static/start.js','/out/scripts/app.js','/out/scripts/more.js'])
 for(const out of outputFiles.slice(1)) assert.match(out.text,/import "\/assets\/static\/start.js";/)
})
test('a copied inject path cannot overwrite the entry output and invalid names fail',()=>{
 assert.throws(()=>buildSync(options({assetNames:'app'})),/Two output files/)
 assert.throws(()=>buildSync(options({assetNames:'../x'})),/Invalid asset path/)
})

test('copy injection requires a bundle',()=>{
 assert.throws(()=>buildSync(options({bundle:false})),/Cannot inject "src\/start.js" with the "copy" loader without bundling enabled/)
})

test('split entries share one copied file and import it relative to each output',()=>{
 const result=buildSync(options({entryPoints:['/src/app.ts','/src/more.ts'],splitting:true,
   files:{'/src/app.ts':"trace('app')",'/src/more.ts':'trace(2)','/src/start.js':asset},
   entryNames:'scripts/[name]'}))
 assert.deepEqual(result.outputFiles.map(f=>f.path),['/out/static/start.js','/out/scripts/app.js','/out/scripts/more.js'])
 for(const out of result.outputFiles.slice(1)) assert.match(out.text,/from "\.\.\/static\/start\.js";/)
})

test('rebuilding a copied provider refreshes bytes and import paths after a failed load',async()=>{
 let data='trace(1)'
 const ctx=await context(options({assetNames:'[name]-[hash]',plugins:[{name:'fixture',setup(api){
   api.onLoad({filter:/start\.js$/},()=>{if(data==null) throw Error('missing provider')
     return {contents:data,loader:'copy'}})
 }}]}))
 try{
   const first=(await ctx.rebuild()).outputFiles
   assert.equal(first[0].text,'trace(1)')
   data=null
   await assert.rejects(ctx.rebuild(),/missing provider/)
   data='trace(2)'
   const final=(await ctx.rebuild()).outputFiles
   assert.equal(first[0].text,'trace(1)')
   assert.equal(final[0].text,'trace(2)')
   assert.notEqual(first[0].path,final[0].path)
   assert.ok(final[1].text.includes(final[0].path.split('/').at(-1)))
   assert.ok(!final[1].text.includes(first[0].path.split('/').at(-1)))
 }finally{await ctx.dispose()}
})
