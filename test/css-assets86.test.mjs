import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {buildSync} from '../index.mjs'

function build(css,options={}) {
  const result=buildSync({
    files:{'in.css':css,'x.img':'OK'},entryPoints:['in.css'],bundle:true,write:false,
    loader:{'.img':'file'},assetNames:'[name]',outdir:'out',publicPath:'https://cdn.test',
    metafile:true,...options,
  })
  const text=result.outputFiles.find(f=>f.path==='/out/in.css').text
  return {text,meta:result.metafile?.outputs['out/in.css'],files:result.outputFiles}
}

test('the same public URL can refer to an emitted asset and a separate external request',()=>{
  const source='a{background:url(./x.img)}b{background:url(https://cdn.test/x.img)}'
  const {text,meta}=build(source)
  assert.deepEqual(meta.imports,[
    {path:'out/x.img',kind:'url-token'},
    {path:'https://cdn.test/x.img',kind:'url-token',external:true},
  ])
  assert.equal(text,'/* in.css */\na {\n  background: url("https://cdn.test/x.img");\n}\nb {\n  background: url(https://cdn.test/x.img);\n}\n')
  assert.equal(build(source,{metafile:false}).text,text)
  assert.throws(()=>build('a{background:url(./missing.img)}'),/Could not resolve "\.\/missing\.img"/)
})

test('CSS minification preserves external and emitted URL identities in either order',()=>{
  const local='b{background:url(./x.img?v=1)}'
  const remote='a{background:url(https://cdn.test/x.img?v=1)}'
  const printed='b{background:url("https://cdn.test/x.img?v=1")}'
  const file={path:'out/x.img?v=1',kind:'url-token'}
  const external={path:'https://cdn.test/x.img?v=1',kind:'url-token',external:true}
  for(const loader of ['file','copy']) {
    const options={minify:true,loader:{'.img':loader}}
    const first=build(remote+local,options)
    assert.equal(first.text,remote+printed)
    assert.deepEqual(first.meta.imports,[external,file])
    assert.equal(first.meta.inputs['in.css'].bytesInOutput,92)
    const last=build(local+remote,options)
    assert.equal(last.text,printed+remote)
    assert.deepEqual(last.meta.imports,[file,external])
    assert.equal(build(local+remote,{...options,metafile:false}).text,last.text)
  }
})

test('asset substitution leaves authored paths and strings intact and shifts generated columns',()=>{
  const css='p{mask:url(./x.img);color:red;content:"url(f:0)"}q{mask:url(f:0)}'
  const {text,files,meta}=build(css,{minify:true,external:['f:*'],sourcemap:'external'})
  assert.equal(text,'p{mask:url("https://cdn.test/x.img");color:red;content:"url(f:0)"}q{mask:url(f:0)}')
  assert.deepEqual(meta.imports,[
    {path:'out/x.img',kind:'url-token'},
    {path:'f:0',kind:'url-token',external:true},
  ])
  const reader=new SourceMap(JSON.parse(files.find(f=>f.path==='/out/in.css.map').text))
  const color=reader.findEntry(0,37)
  assert.equal(color.generatedColumn,37)
  assert.equal(color.originalColumn,20)
  assert.equal(color.originalSource,'../in.css')
})

test('an imported sheet cannot capture an escaped external URL from a later rule',()=>{
  const {text,meta}=build('',{
    files:{'in.css':'@import "./other.css";b{mask:url("f\\3a 0");content:"url(f:1)"}',
      'other.css':'a{background:url(x.img)}','x.img':'ok'},
    external:['f:*'],minify:true,
  })
  assert.equal(text,'a{background:url("https://cdn.test/x.img")}b{mask:url(f:0);content:"url(f:1)"}')
  assert.deepEqual(meta.imports,[
    {path:'out/x.img',kind:'url-token'},
    {path:'f:0',kind:'url-token',external:true},
  ])
})

test('the CSS expansion limit counts each URL in UTF-8 even when minifying',()=>{
  const options={publicPath:'https://cdn.test/'+'界'.repeat(45000),minify:true,metafile:false}
  assert.throws(()=>build('a{mask:url(x.img)}b{background:url(x.img)}',options),/Expanded CSS exceeds 256 KiB/)
  assert.equal(build('a{mask:url(x.img)}',{minify:true}).text,'a{mask:url("https://cdn.test/x.img")}')
})
