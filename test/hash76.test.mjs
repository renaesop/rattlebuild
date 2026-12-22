import {test} from 'node:test'
import assert from 'node:assert/strict'
import {basename} from 'node:path'
import {buildSync} from '../index.mjs'

// Filename vectors from independent esbuild 0.28.2 CLI builds.
const files={
  'foo/main.js':'export {default} from "./picture.bin"',
  'foo/other.js':'export {default as red} from "./picture.bin";export {default as blue} from "./next.bin"',
  'foo/picture.bin':'graphic','foo/next.bin':'info',
}
function bundle(entry,format,extra={}) {
  const {outputFiles}=buildSync({files,entryPoints:[entry],format,bundle:true,outdir:'out',
    entryNames:'[name]-[hash]',loader:{'.bin':'file'},write:false,...extra})
  const script=outputFiles.find(f=>f.path.endsWith('.js'))
  return {script,outputFiles,names:outputFiles.map(f=>basename(f.path)).sort()}
}
function execute(script) {
  const mod={exports:{}}
  Function('module',script.text)(mod)
  return mod.exports
}

test('public paths change file re-export entry names and leave the asset name intact',()=>{
  for(const [options,name,url] of [
    [{},'main-VTYIB74I.js','./picture-4QSWW34C.bin'],
    [{publicPath:'assets'},'main-6QAWCS52.js','assets/picture-4QSWW34C.bin'],
    [{publicPath:'https://example.org/p/images'},'main-RHOATFV3.js','https://example.org/p/images/picture-4QSWW34C.bin'],
  ]){
    const {names,script}=bundle('foo/main.js','cjs',options)
    assert.deepEqual(names,[name,'picture-4QSWW34C.bin'])
    assert.equal(execute(script).default,url)
  }
})

test('file re-exports retain dependency order even when the export names sort differently',async()=>{
  for(const [format,name] of [['esm','other-YGDWITNP.js'],['cjs','other-BXPMY4F2.js']]){
    const {names,script}=bundle('foo/other.js',format,{publicPath:'assets'})
    assert.deepEqual(names,['next-AHXOI4DM.bin',name,'picture-4QSWW34C.bin'])
    const mod=format==='esm'?await import('data:text/javascript,'+encodeURIComponent(script.text)):execute(script)
    assert.equal(mod.red,'assets/picture-4QSWW34C.bin')
    assert.equal(mod.blue,'assets/next-AHXOI4DM.bin')
  }
})

test('asset templates, banners and relative paths participate in linked filenames',()=>{
  const {names,script}=bundle('foo/main.js','cjs',{entryNames:'js/[name]-[hash]',assetNames:'img/[name]',
    banner:{js:'// Demo'},footer:{js:'// End'}})
  assert.deepEqual(names,['main-WUTDFMWW.js','picture.bin'])
  assert.equal(execute(script).default,'../img/picture.bin')
  assert.match(script.text,/^\/\/ Demo\n/)
  assert.ok(script.text.endsWith('// End\n'))
  assert.deepEqual(bundle('foo/main.js','esm',{assetNames:'img/[name]-[hash]'}).names,
    ['main-IJEJIVCE.js','picture-4QSWW34C.bin'])
  assert.throws(()=>bundle('foo/main.js','esm',{assetNames:'../[name]'}),/Invalid asset path/)
})

test('asset bytes flow into entry names through their published paths',()=>{
  assert.deepEqual(bundle('foo/main.js','esm').names,['main-IS4MVA3L.js','picture-4QSWW34C.bin'])
  assert.deepEqual(bundle('foo/main.js','esm',{files:{...files,'foo/picture.bin':'photo'}}).names,
    ['main-XANROKWK.js','picture-ZZSQFNAY.bin'])
  const stable={assetNames:'[name]'}
  for(const contents of ['photo','graphic'])
    assert.deepEqual(bundle('foo/main.js','esm',{...stable,files:{...files,'foo/picture.bin':contents}}).names,
      ['main-ED2BDSEG.js','picture.bin'])
})

test('equivalent asset paths produce the same URL, filename and output location',async()=>{
  for(const assetNames of ['lib/[name]','lib//[name]','lib/./[name]','./lib/[name]']){
    const {names,script,outputFiles}=bundle('foo/main.js','esm',{publicPath:'app',assetNames})
    assert.match(outputFiles.find(f=>f.path.endsWith('.bin')).path,/[/\\]out[/\\]lib[/\\]picture\.bin$/)
    assert.deepEqual(names,['main-PI2Q7BEO.js','picture.bin'])
    const mod=await import('data:text/javascript,'+encodeURIComponent(script.text))
    assert.equal(mod.default,'app/lib/picture.bin')
  }
  assert.throws(()=>bundle('foo/main.js','esm',{assetNames:'./lib//../[name]'}),/Invalid asset path/)
})

test('ESM banners precede the first file comment in the entry fingerprint',()=>{
  const {names,script}=bundle('foo/main.js','esm',{banner:{js:'// Demo'}})
  assert.deepEqual(names,['main-GJJLEXPC.js','picture-4QSWW34C.bin'])
  assert.match(script.text,/^\/\/ Demo\n/)
})

test('a URL suffix stays in the script fingerprint and is omitted from the asset filename',async()=>{
  for(const [format,name] of [['esm','main-QGAE4API.js'],['cjs','main-TAOM2KOP.js']]){
    const {names,script}=bundle('foo/main.js',format,{entryNames:'js/[name]-[hash]',
      files:{...files,'foo/main.js':'export {default} from "./picture.bin?v=1"'}})
    assert.deepEqual(names,[name,'picture-4QSWW34C.bin'])
    const mod=format==='esm'?await import('data:text/javascript,'+encodeURIComponent(script.text)):execute(script)
    assert.equal(mod.default,'../picture-4QSWW34C.bin?v=1')
  }
})
