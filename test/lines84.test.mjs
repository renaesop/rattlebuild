import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {transformSync,buildSync} from '../index.mjs'

test('lineLimit uses safe argument boundaries and keeps return values intact',()=>{
  const opts={lineLimit:10}
  const {code}=transformSync('function run(){return call(one,two,three,four)}',opts)
  assert.equal(code,'function run() {\n  return call(\n  one, two,\n  three, four);\n}\n')
  assert.equal(Function('call','one','two','three','four',code+'return run()')((...xs)=>xs.join(''),1,2,3,4),'1234')
  assert.equal(transformSync('foo(1,2,3,4,5,6);bar(7,8)',{...opts,minifyWhitespace:true}).code,'foo(1,2,3,\n4,5,6);bar(\n7,8);\n')
})

test('long strings preserve escapes, Unicode and mapped token columns',()=>{
  const {code,map}=transformSync('send("abcdefghijklmno",42);',{lineLimit:10,sourcemap:true})
  assert.equal(code,'send("abcd\\\nefghijklmn\\\no", 42);\n')
  const point=new SourceMap(JSON.parse(map)).findEntry(2,4)
  assert.deepEqual([point.originalLine,point.originalColumn],[0,23])
  const payload='a"🍋\\b\n😀xyz'
  const output=transformSync('send('+JSON.stringify(payload)+')',{lineLimit:5,charset:'utf8'}).code
  const seen=[]
  Function('send',output)(value=>seen.push(value))
  assert.deepEqual(seen,[payload])
})

test('CSS line limits wrap descendant selectors, declarations and long URLs',()=>{
  const {code}=transformSync('a b c d e f g {color: red;display:block}',{loader:'css',lineLimit:10})
  assert.equal(code,'a b c d e f\ng {\n  color: red;\n  display:\n    block;\n}\n')
  const {outputFiles:[style]}=buildSync({files:{'a.css':'a{background:url(abcdefghi.png)}'},entryPoints:['a.css'],
    write:false,bundle:false,outfile:'out.css',minifyWhitespace:true,lineLimit:10})
  assert.equal(style.text,'a{background:url("\\\nabcdefghi.\\\npng")}\n')
})

test('CLI accepts unsigned limits, zero disables wrapping and invalid inputs fail',()=>{
  const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
  const run=value=>spawnSync(process.execPath,[cli,'--line-limit='+value],{input:'send("abcdefghijklmno",42);',encoding:'utf8'})
  assert.equal(run('10').stdout,'send("abcd\\\nefghijklmn\\\no", 42);\n')
  assert.equal(run('0').stdout,'send("abcdefghijklmno", 42);\n')
  for(const value of [-1,'2',0.5,Infinity,2147483648]) {
    assert.throws(()=>transformSync('x',{lineLimit:value}),/lineLimit/)
    assert.throws(()=>buildSync({stdin:{contents:'x'},write:false,lineLimit:value}),/lineLimit/)
  }
  for(const value of ['-1','','1.2','0x30']) assert.notEqual(run(value).status,0)
})

test('line breaks preserve strict mode, tagged templates, regex literals and throw',()=>{
  const input='"use strict";function f(){try{throw "abcdefghi"}catch(err){return err}};send(this,f(),String.raw`row\\column`,/foo|bar/.test("bar"))'
  const {code}=transformSync(input,{lineLimit:4})
  const seen=[]
  Function('send',code)((...v)=>seen.push(...v))
  assert.deepEqual(seen,[undefined,'abcdefghi','row\\column',true])
})

test('a malformed CSS URL is never repaired by a line break',()=>{
  const {code}=transformSync('a{background:url(bad(value)}',{loader:'css',lineLimit:5})
  assert.ok(code.includes('url(bad(value)'))
})

test('zero and large limits preserve the selected virtual build path',()=>{
  const settings={files:{'x.js':'send(1)'},entryPoints:['x.js'],write:false}
  for(const lineLimit of [0,1000]) {
    const {outputFiles:[file]}=buildSync({...settings,lineLimit})
    assert.equal(file.path,'bundle.js')
    assert.match(file.text,/send\(1\);/)
  }
})

test('wrapped CSS source maps carry later declarations across escaped newlines',()=>{
  const {code,map}=transformSync('a{background:url(test.svg);color:red}',{loader:'css',lineLimit:8,sourcemap:true})
  assert.equal(code.split('\n')[5],'    red;')
  const p=new SourceMap(JSON.parse(map)).findEntry(5,4)
  assert.deepEqual([p.originalLine,p.originalColumn],[0,33])
})

test('entry digests follow emitted bytes when the limit is inactive or wraps a string',()=>{
  const path=lineLimit=>buildSync({files:{'main.js':'send("abcdefghijklmno",42);'},entryPoints:['main.js'],
    entryNames:'[name]-[hash]',lineLimit,outdir:'out',write:false,bundle:false}).outputFiles[0].path
  assert.equal(path(0),'/out/main-5NNJQT22.js')
  assert.equal(path(1000),'/out/main-5NNJQT22.js')
  assert.equal(path(10),'/out/main-EG25MHKZ.js')
})

test('linked JavaScript and CSS paths never contain line continuations',()=>{
  const options={entryPoints:['main.js'],lineLimit:5,outdir:'out',write:false,bundle:true,format:'esm'}
  const split=buildSync({...options,splitting:true,chunkNames:'static/[name]',
    files:{'main.js':'import("./longfile.js")','longfile.js':'export const x=42'}})
  assert.match(split.outputFiles[0].text,/"\.\/static\/longfile\.js"/)
  const files={'main.js':'import "./a.css";import x from "./longfile.png";send(x);',
    'a.css':'a {background:url("./longfile.png")}','longfile.png':'test'}
  const {outputFiles}=buildSync({...options,files,loader:{'.png':'file'},assetNames:'static/[name]'})
  for(const ext of ['js','css']) assert.ok(outputFiles.find(f=>f.path==='/out/main.'+ext).text.includes('"./static/longfile.png"'))
})

test('compact entry hashes include the final newline even with no limit',()=>{
  const options={files:{'main.js':'send("abcdefghijklmno",42);'},entryPoints:['main.js'],
    entryNames:'[name]-[hash]',outdir:'out',write:false,bundle:false,minifyWhitespace:true}
  for(const extra of [{},{lineLimit:0},{lineLimit:1000}]) {
    const [file]=buildSync({...options,...extra}).outputFiles
    assert.equal(file.text,'send("abcdefghijklmno",42);\n')
    assert.equal(file.path,'/out/main-V6JP5PUJ.js')
  }
  const [wrapped]=buildSync({...options,lineLimit:10}).outputFiles
  assert.equal(wrapped.path,'/out/main-R4326FO2.js')
})

test('disabling line limits keeps compact standalone CSS byte-for-byte unchanged',()=>{
  const opts={stdin:{contents:':global(.frame) .item{color:red}',loader:'local-css'},write:false,minifyWhitespace:true}
  for(const lineLimit of [undefined,0]) {
    assert.equal(buildSync({...opts,lineLimit}).outputFiles[0].text,'.frame .stdin_item{color:red}')
  }
})
