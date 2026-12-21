import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync,context,transformSync} from '../index.mjs'
import {resolve} from 'node:path'

const base={absWorkingDir:resolve('/fixture'),entryPoints:['src/entry.js'],outfile:'out/app.js',
  files:{'src/entry.js':'x = typeof y === "object!"'},bundle:true,write:false,metafile:true,format:'cjs'}
const input=resolve('/fixture/src/entry.js')
const output=resolve('/fixture/out/app.js')
test('absPaths keeps code, log and metafile paths independent',async()=>{
  for(const absPaths of [[],['log'],['code'],['metafile'],['metafile','code','log']]) {
    const {outputFiles,warnings,metafile}=await build({...base,absPaths})
    assert.equal(outputFiles[0].path,output)
    assert.equal(outputFiles[0].text,'// '+(absPaths.includes('code')?input:'src/entry.js')+'\nx = typeof y === "object!";\n')
    assert.equal(warnings[0].location.file,absPaths.includes('log')?input:'src/entry.js')
    const entry=absPaths.includes('metafile')?input:'src/entry.js',out=absPaths.includes('metafile')?output:'out/app.js'
    assert.deepEqual(Object.keys(metafile.inputs),[entry])
    assert.deepEqual(Object.keys(metafile.outputs),[out])
    assert.deepEqual(Object.keys(metafile.outputs[out].inputs),[entry])
    assert.equal(metafile.outputs[out].entryPoint,entry)
  }
})
test('absolute metadata preserves original imports, suffixes and virtual namespaces',async()=>{
  const {metafile,outputFiles}=await build({...base,absPaths:['metafile','code'],format:'esm',
    files:{'src/entry.js':'import "./sheet.css";import "virtual";import "pkg"',
      'src/sheet.css':'.icon{background:url(./img.png?v=1)}','src/img.png':'image'},
    loader:{'.png':'file'},assetNames:'[name]',external:['pkg'],plugins:[{name:'virtual',setup(b){
      b.onResolve({filter:/^virtual$/},()=>({path:'side',namespace:'memory'}))
      b.onLoad({filter:/.*/,namespace:'memory'},()=>({contents:'send(1)'}))
    }}]})
  const css=resolve('/fixture/src/sheet.css'),img=resolve('/fixture/src/img.png')+'?v=1'
  assert.deepEqual(metafile.inputs[input].imports,[
    {path:css,original:'./sheet.css',kind:'import-statement'},
    {path:'memory:side',original:'virtual',kind:'import-statement'},
    {path:'pkg',kind:'import-statement',external:true},
  ])
  assert.deepEqual(metafile.inputs[css].imports,[{path:img,original:'./img.png?v=1',kind:'url-token'}])
  assert.equal(metafile.outputs[output].cssBundle,resolve('/fixture/out/app.css'))
  assert.deepEqual(Object.keys(metafile.outputs[resolve('/fixture/out/img.png')].inputs),[img])
  const text=outputFiles.find(f=>f.path.endsWith('.css')).text
  assert.ok(text.startsWith('/* '+css+' */\n'))
  assert.ok(text.includes('img.png?v=1'))
  assert.ok(!text.includes('/fixture/out/'))
})
test('a context snapshots path options and diagnostics retain explicit source labels',async t=>{
  const absPaths=['log']
  const promise=context({...base,absPaths})
  absPaths[0]='code'
  const ctx=await promise
  t.after(()=>ctx.dispose())
  for(let i=0;i<2;i++) {
    const r=await ctx.rebuild()
    assert.equal(r.warnings[0].location.file,input)
    assert.ok(r.outputFiles[0].text.startsWith('// src/entry.js\n'))
  }
  const standalone=transformSync('typeof x === "none"',{absPaths:['log'],sourcefile:'example.js'})
  assert.equal(standalone.warnings[0].location.file,'example.js')
})
test('invalid path channels fail before loading files',()=>{
  let loads=0
  for(const absPaths of ['code',null,[1],['source']]) {
    assert.throws(()=>buildSync({...base,absPaths,files:undefined,readFile(){loads++;return 'x()'}}),/absPaths/)
  }
  assert.equal(loads,0)
})
test('diagnostic paths do not become map sources or change dynamic import URL bases',()=>{
  const {outputFiles}=buildSync({...base,sourcemap:true,absPaths:['log','code','metafile']})
  const map=JSON.parse(outputFiles.find(f=>f.path.endsWith('.map')).text)
  assert.deepEqual(map.sources,['../src/entry.js'])
  const split=buildSync({...base,format:'esm',outfile:undefined,outdir:'out',splitting:true,
    absPaths:['metafile'],files:{'src/entry.js':'export const load=()=>import("./dep")','src/dep.js':'export const n=1'}})
  const main=resolve('/fixture/out/entry.js')
  const edge=split.metafile.outputs[main].imports.find(i=>i.kind==='dynamic-import')
  assert.ok(split.outputFiles.some(f=>f.path===edge.path))
  assert.ok(split.outputFiles.find(f=>f.path===main).text.includes('import("./dep-'))
  assert.equal(split.metafile.outputs[edge.path].entryPoint,resolve('/fixture/src/dep.js'))
})
