import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(files,extra={}) {
  const result=buildSync({absWorkingDir:'/',files,entryPoints:['/entry.css'],outdir:'/out',
    bundle:true,write:false,...extra})
  assert.deepEqual(result.warnings,[])
  return result.outputFiles
}

test('plain CSS imports retain their last position and source comments',()=>{
  const files={
    '/entry.css':'@import "./a.css";@import "./b.css";',
    '/a.css':'@import "./shared.css";p{color:green}',
    '/b.css':'@import "./shared.css";b{color:blue}',
    '/shared.css':'p{color:red}',
  }
  assert.equal(bundle(files)[0].text,
    '/* a.css */\np {\n  color: green;\n}\n\n/* shared.css */\np {\n  color: red;\n}\n\n/* b.css */\nb {\n  color: blue;\n}\n\n/* entry.css */\n')
  assert.equal(bundle(files,{minifyWhitespace:true})[0].text,'p{color:green}p{color:red}b{color:blue}')
  assert.equal(bundle(files,{bundle:false})[0].text,'@import "./a.css";\n@import "./b.css";\n')
})

test('the active import chain breaks cycles but other entries keep their own evaluation order',()=>{
  const files={'/a.css':'@import "./b.css";a{color:red}','/b.css':'@import "./a.css";b{color:blue}'}
  assert.deepEqual(bundle(files,{entryPoints:['/a.css','/b.css'],minifyWhitespace:true}).map(f=>f.text),
    ['b{color:blue}a{color:red}','a{color:red}b{color:blue}'])
})

test('conditional imports and named layer registration keep their own order',()=>{
  const files={
    '/entry.css':'@layer reset;@import "./base.css" layer(theme) print;@import "./base.css" screen;',
    '/base.css':'p{color:red}',
  }
  assert.equal(bundle(files)[0].text,'@layer reset;\n\n/* base.css */\n@media print {\n  @layer theme {\n    p {\n      color: red;\n    }\n  }\n}\n\n/* base.css */\n@media screen {\n  p {\n    color: red;\n  }\n}\n\n/* entry.css */\n')
  assert.equal(bundle({'/entry.css':'@import "https://example.org/base.css" print;'})[0].text,
    '@import "https://example.org/base.css" print;\n\n/* entry.css */\n')
})

test('text and binary loaders generate URLs from the original bytes',()=>{
  const files={'/entry.css':'a{mask:url(x.bin);background:url(x.png);src:url(x.txt)}',
    '/x.bin':new Uint8Array([255,0]),'/x.png':new Uint8Array([0,1]),'/x.txt':'hé'}
  assert.equal(bundle(files,{loader:{'.bin':'binary','.png':'base64','.txt':'text'}}).at(-1).text,
    '/* entry.css */\na {\n  mask: url(data:application/octet-stream;base64,/wA=);\n  background: url(data:image/png;base64,AAE=);\n  src: url(data:text/plain;base64,aMOp);\n}\n')
  assert.throws(()=>bundle({'/entry.css':'a{src:url(script.js)}','/script.js':'export default 1'}),/loader/i)
})

test('asset URLs are relative to each CSS output, with public overrides and fragments',()=>{
  const files={'/src/a.css':'@import "./shared.css";','/src/sub/b.css':'@import "../shared.css";',
    '/src/shared.css':'p{mask:url("./some icon.bin#shape")}','/src/some icon.bin':'payload'}
  const extra={loader:{'.bin':'file'},assetNames:'assets/[name]',entryPoints:['/src/a.css','/src/sub/b.css']}
  const outputs=bundle(files,extra)
  assert.deepEqual(outputs.map(f=>f.path),['/out/assets/some icon.bin','/out/a.css','/out/sub/b.css'])
  assert.equal(outputs[1].text,'/* src/shared.css */\np {\n  mask: url("./assets/some icon.bin#shape");\n}\n\n/* src/a.css */\n')
  assert.equal(outputs[2].text,'/* src/shared.css */\np {\n  mask: url("../assets/some icon.bin#shape");\n}\n\n/* src/sub/b.css */\n')
  assert.equal(bundle(files,{...extra,publicPath:'https://cdn.example'}).at(-1).text,
    '/* src/shared.css */\np {\n  mask: url("https://cdn.example/assets/some icon.bin#shape");\n}\n\n/* src/sub/b.css */\n')
})

test('CSS extension candidates skip JavaScript and source labels cannot close a comment',()=>{
  const files={'/entry.css':'@import "./*/theme";','/*/theme.css':'p{color:teal}','/*/theme.js':'throw 1'}
  assert.equal(bundle(files,{resolveExtensions:['.js','.css']})[0].text,
    '/* *\\/theme.css */\np {\n  color: teal;\n}\n\n/* entry.css */\n')
  assert.throws(()=>bundle({'/entry.css':'@import "./x.js";','/x.js':'export default 0'}),/stylesheet/i)
})

test('inline CSS imports decode paths locally and reject malformed bytes or implicit disk access',()=>{
  const entry='/entry.css'
  const input='@import "data:text/css,p%7Bcolor:%72ed%7D";@import "data:text/css;base64,YXtjb2xvcjpibHVlfQ==";'
  assert.equal(bundle({[entry]:input})[0].text,
    '/* <data:text/css,p%7Bcolor:%72ed%7D> */\np {\n  color: red;\n}\n\n/* <data:text/css;base64,YXtjb2xvcjpibHVlfQ==> */\na {\n  color: blue;\n}\n\n/* entry.css */\n')
  for(const value of ['data:text/css,%xy','data:text/css;base64,!!','data:text/css;base64,/w==',
    'data:text/css,@import%20%22/other.css%22;']) {
    assert.throws(()=>bundle({[entry]:'@import "'+value+'";','/other.css':'body{color:red}'}),/data URL/i)
  }
})

test('multiple fragments share an asset without rewriting strings or output paths',()=>{
  const files={'/entry.css':'a{background:url(logo.bin#top);mask:url(logo.bin#bottom);content:"url(logo.bin#top)"}',
    '/logo.bin':'data'}
  const results=bundle(files,{loader:{'.bin':'file'},assetNames:'[name]'})
  assert.deepEqual(results.map(f=>f.path),['/out/logo.bin','/out/entry.css'])
  assert.equal(results[1].text,'/* entry.css */\na {\n  background: url("./logo.bin#top");\n  mask: url("./logo.bin#bottom");\n  content: "url(logo.bin#top)";\n}\n')
})

test('a referenced CSS resource is needed even in a package without JS side effects',()=>{
  const files={'/entry.css':'a{background:url(pkg/icon.bin)}','/node_modules/pkg/package.json':'{"sideEffects":false}',
    '/node_modules/pkg/icon.bin':'payload'}
  const results=bundle(files,{loader:{'.bin':'file'},assetNames:'[name]'})
  assert.deepEqual(results.map(f=>f.path),['/out/icon.bin','/out/entry.css'])
  assert.equal(results[1].text,'/* entry.css */\na {\n  background: url("./icon.bin");\n}\n')
})
