import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,transform,transformSync} from '../index.mjs'

test('asset naming uses the content hash, preserves bytes and separates the public URL from the disk path',async()=>{
  const files={'main.js':'import url from "./logo.bin"; export default url','logo.bin':new Uint8Array([0,255,254])}
  const opts={files,entryPoints:['main.js'],format:'cjs',loader:{'.bin':'file'},write:false,bundle:true,outdir:'dist'}
  for(const [extra,path,value] of [
    [{},'/dist/logo-AZIBSP54.bin','./logo-AZIBSP54.bin'],
    [{assetNames:'files/[ext]/name=[name]-[hash]',publicPath:'https://static.example/'},
      '/dist/files/bin/name=logo-AZIBSP54.bin','https://static.example/files/bin/name=logo-AZIBSP54.bin'],
  ]) {
    const {outputFiles}=await build({...opts,...extra})
    assert.deepEqual([...outputFiles.find(x=>x.path===path).contents],[0,255,254])
    const m={exports:{}}
    Function('module',outputFiles.find(x=>x.path.endsWith('main.js')).text)(m)
    assert.equal(m.exports.default,value)
  }
  for(const assetNames of ['../bad','[name]/../../bad','/abs','x\\name','C:/bad','[bogus]']) {
    await assert.rejects(build({...opts,assetNames}),/asset path/)
  }
})

test('base64 input distinguishes UTF-8 text and binary data without decoding it',async()=>{
  for(const [contents,expected] of [['ÿ','module.exports = "w78=";\n'],[Uint8Array.of(255),'module.exports = "/w==";\n']]) {
    assert.equal(transformSync(contents,{loader:'base64'}).code,expected)
    const {outputFiles}=await build({stdin:{contents,loader:'base64'},write:false})
    assert.equal(outputFiles[0].text,expected)
  }
  assert.equal((await transform('hi',{loader:'base64',format:'esm'})).code,'export default "aGk=";\n')
})

test('banner and footer have separate lines and shift the generated JS mappings',async()=>{
  const opts={banner:'// one\n// two',footer:'// end',sourcemap:true}
  const {code,map}=await transform('answer(42)',opts)
  assert.equal(code,'// one\n// two\nanswer(42);\n// end\n')
  assert.match(JSON.parse(map).mappings,/^;;AAAA/)
  assert.throws(()=>transformSync('1',{banner:3}),/banner/)
  assert.throws(()=>transformSync('1',{footer:{js:'x'}}),/footer/)
})

test('local-css and global-css have opposite default scopes with explicit overrides',async()=>{
  const options={banner:'/* head */',footer:'/* end */',minifyWhitespace:true,sourcefile:'theme.css'}
  const text='.a :local(.b) :global(.c){color:red}'
  assert.equal((await transform(text,{...options,loader:'local-css'})).code,'/* head */\n.theme_a .theme_b .c{color:red}\n/* end */\n')
  assert.equal(transformSync(text,{...options,loader:'global-css'}).code,'/* head */\n.a .theme_b .c{color:red}\n/* end */\n')
})

test('the longest loader extension controls module CSS and plain styles have an empty namespace',async()=>{
  const files={
    'entry.js':'import * as a from "./blue.module.css"; import * as b from "./green.css"; export const keys=[a.blue,b.green]',
    'blue.module.css':'.blue{color:blue}', 'green.css':'.green{color:green}',
  }
  for(const [loader,values] of [
    [undefined,['blue_blue',undefined]],
    [{'.module.css':'css','.css':'local-css'},[undefined,'green_green']],
  ]) {
    const {outputFiles}=await build({files,loader,entryPoints:['entry.js'],format:'cjs',outfile:'app.js',write:false})
    const m={exports:{}}
    Function('module',outputFiles.find(f=>f.path.endsWith('app.js')).text)(m)
    assert.deepEqual(m.exports.keys,values)
  }
})

test('dynamic and CommonJS imports of stylesheet resources yield namespace objects',async()=>{
  const opts={files:{'theme.module.css':'.title{color:red}','reset.css':'body{margin:0}'},
    stdin:{contents:'export const theme=require("./theme.module.css");export const reset=require("./reset.css"); export function load(){return import("./reset.css")}'},
    bundle:true,format:'cjs',outfile:'app.js',write:false}
  const {outputFiles}=await build(opts)
  const m={exports:{}}
  Function('module',outputFiles.find(f=>f.path.endsWith('app.js')).text)(m)
  assert.equal(m.exports.theme.title,'theme_title')
  assert.deepEqual(Object.keys(m.exports.reset),[])
  assert.equal(m.exports.reset,await m.exports.load())
})

test('binary uses fromBase64 only when explicitly enabled',()=>{
  const {code}=transformSync(Uint8Array.of(0,255,128,1,0),{loader:'binary',supported:{'from-base64':true}})
  assert.equal(code,'module.exports = Uint8Array.fromBase64("AP+AAQA=");\n')
  assert.doesNotMatch(transformSync(Uint8Array.of(0,255),{loader:'binary'}).code,/fromBase64/)
})
