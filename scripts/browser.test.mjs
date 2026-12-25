import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {brotliDecompressSync, gunzipSync, gzipSync} from 'node:zlib'
import * as original from '../index.mjs'
import * as browser from '../dist/browser/index.mjs'

const read=path=>readFileSync(new URL('../'+path,import.meta.url))

test('each browser asset has two lossless HTTP encodings',()=>{
  for(const path of ['index.mjs','dist/rattlebuild.wasm']) {
    const file='dist/browser/'+path, bytes=read(file)
    assert.deepEqual(gunzipSync(read(file+'.gz')),bytes)
    assert.deepEqual(brotliDecompressSync(read(file+'.br')),bytes)
    if(path.endsWith('.wasm')) {
      assert.deepEqual(bytes,read(path))
    } else {
      assert.ok(bytes.length<read(path).length)
      assert.ok(read(file+'.gz').length<gzipSync(read(path),{level:9}).length)
    }
  }
})

test('the compact entry preserves exports and loads its own adjacent Wasm',async()=>{
  assert.deepEqual(Object.keys(browser),Object.keys(original))
  assert.deepEqual(Object.keys(browser.default),Object.keys(original.default))
  assert.equal(browser.version,original.version)
  assert.equal(browser.rattlebuildVersion,original.rattlebuildVersion)
  const source='const twice = (n: number) => n * 2; export {twice}'
  const options={loader:'ts',minify:true,sourcemap:'external'}
  const expected=original.transformSync(source,options)
  assert.deepEqual(await browser.transform(source,options),expected)
  browser.stop()
  assert.deepEqual(browser.transformSync(source,options),expected)
})

test('the compact host preserves virtual bundle output and input limits',async()=>{
  const options={entryPoints:['entry.js'],bundle:true,format:'esm',write:false,metafile:true,files:{
    'entry.js':'import {value} from "./dep"; export const result = value + 1',
    'dep.ts':'export const value: number = 41',
  }}
  const expected=original.buildSync(options)
  const actual=await browser.build(options)
  assert.deepEqual(actual.metafile,expected.metafile)
  assert.deepEqual(actual.outputFiles.map(f=>f.text),expected.outputFiles.map(f=>f.text))
  assert.throws(()=>browser.transformSync(' '.repeat(256*1024+1)),/256 KiB/)
})
