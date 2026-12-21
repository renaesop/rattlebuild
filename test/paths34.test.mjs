import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

const build=(files,opts={})=>buildSync({files,entryPoints:['entry.js'],bundle:true,write:false,
  outdir:'out',format:'esm',...opts})

test('identical output from a repeated entry is emitted only once',()=>{
  const result=build({'entry.js':'send(123)'},{entryPoints:['entry.js','entry.js'],metafile:true})
  assert.deepEqual(result.outputFiles.map(f=>f.text),['// entry.js\nsend(123);\n'])
  assert.deepEqual(Object.keys(result.metafile.outputs),['out/entry.js'])
})

test('identical binary assets are shared and different bytes at the same output path fail',()=>{
  const files={'entry.js':'import a from "./left/p.dat";import b from "./right/p.dat";send(a,b)',
    'left/p.dat':Uint8Array.of(0,255,128),'right/p.dat':Uint8Array.of(0,255,128)}
  const options={loader:{'.dat':'file'},assetNames:'[name]',metafile:true}
  const {outputFiles,metafile}=build(files,options)
  assert.equal(outputFiles.length,2)
  assert.deepEqual([...outputFiles.find(f=>f.path.endsWith('/p.dat')).contents],[0,255,128])
  assert.deepEqual(Object.keys(metafile.inputs).sort(),['entry.js','left/p.dat','right/p.dat'])
  let pair
  Function('send',outputFiles.find(f=>f.path.endsWith('/entry.js')).text)((a,b)=>{pair=[a,b]})
  assert.deepEqual(pair,['./p.dat','./p.dat'])
  assert.throws(()=>build({...files,'right/p.dat':Uint8Array.of(0,255,127)},options),/share the same path/)
})

test('the original trailing slash or dot component forces directory lookup before extension probing',async()=>{
  for(const [from,spec,expected] of [['entry.js','./lib',1],['entry.js','./lib/',2],['entry.js','./lib/.',2],
    ['lib/read.js','.',2],['lib/child/read.js','..',2],['entry.js','./lib/child/..',2]]){
    const {outputFiles}=build({[from]:'export {n} from "'+spec+'"','lib.js':'export const n=1',
      'lib/index.js':'export const n=2'},{entryPoints:[from]})
    const m=await import('data:text/javascript,'+encodeURIComponent(outputFiles[0].text))
    assert.equal(m.n,expected,spec)
  }
  assert.throws(()=>build({'entry.js':'import "./lib/"','lib.js':'send(1)'}),/resolve/i)
})
