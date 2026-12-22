import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

const make=extra=>buildSync({bundle:true,write:false,outdir:'/out',format:'esm',...extra}).outputFiles

test('asset [dir] follows outbase, including asset URLs from sibling CSS and JS',()=>{
  const files={'src/page/main.js':'import img from "../img/p.bin"; send(img);import "./a.css"',
    'src/page/a.css':'b {background:url(../img/p.bin)}','src/img/p.bin':'x'}
  for(const publicPath of [undefined,'/base']) {
    const output=make({files,entryPoints:['src/page/main.js'],loader:{'.bin':'file'},outbase:'src',
      assetNames:'static[dir]/[name]-[hash]',publicPath})
    assert.deepEqual(output.map(x=>x.path),['/out/static/img/p-LSAMBFUD.bin','/out/page/main.js','/out/page/main.css'])
    const url=publicPath?'/base/static/img/p-LSAMBFUD.bin':'../static/img/p-LSAMBFUD.bin'
    const seen=[]
    Function('send',output[1].text)(v=>seen.push(v))
    assert.deepEqual(seen,[url])
    assert.ok(output[2].text.includes('url("'+url+'")'))
  }
})

test('implicit base uses all entry directories before expanding an asset path',()=>{
  const files={'src/pages/app.js':'import url from "../shared/p.bin";send(url)','src/admin/b.js':'print(2)','src/shared/p.bin':'x'}
  const settings={files,loader:{'.bin':'file'},assetNames:'[dir]/[name]'}
  for(const entryPoints of [['src/pages/app.js','src/admin/b.js'],['src/admin/b.js','src/pages/app.js']]){
    const output=make({...settings,entryPoints})
    assert.ok(output.some(x=>x.path==='/out/shared/p.bin'))
    assert.match(output.find(x=>x.path==='/out/pages/app.js').text,/"\.\.\/shared\/p\.bin"/)
  }
  const only=make({...settings,entryPoints:['src/pages/app.js']})
  assert.equal(only[0].path,'/out/_.._/shared/p.bin')
  for(const assetNames of ['../[dir]/[name]','[dir]/../file','/[dir]','[dir]/[unknown]']) {
    assert.throws(()=>make({...settings,entryPoints:['src/pages/app.js'],assetNames}),/Invalid asset path/)
  }
})

test('explicit output stems retain punctuation while derived names stay portable',()=>{
  const files={'src/book-:.ts':'print(1)','src/other.ts':'print(2)'}
  const output=make({bundle:false,files,entryPoints:['src/book-:.ts',{in:'src/other.ts',out:'final-*'}]})
  assert.deepEqual(output.map(f=>f.path),['/out/book-_.js','/out/final-*.js'])
  assert.throws(()=>make({bundle:false,files,entryPoints:[{in:'src/other.ts',out:'/escape/a'}]}),/Invalid output path/)
})

test('alias resolution strips a single trailing slash and resolves from the working directory',()=>{
  const files={'src/view.js':'import "short/";import "short/ui/check";import "shorter"',
    'lib/once.js':'record(1)','lib/ui/check.js':'record(2)','node_modules/shorter/index.js':'record(3)'}
  const output=make({files,entryPoints:['src/view.js'],alias:{short:'./lib/once.js','short/ui':'./lib/ui'}})
  const log=[]
  Function('record',output[0].text)(n=>log.push(n))
  assert.deepEqual(log,[1,2,3])
})

test('a split JavaScript entry and its CSS use their own extension and content hash',()=>{
  const render=color=>make({files:{'src/main.js':'import "./v.css"; console.log(7)','src/v.css':'a{ color: '+color+' }'},
    entryPoints:['src/main.js'],splitting:true,entryNames:'tree/[ext]/[name]-[hash]'})
  const [js,style]=render('red')
  assert.equal(style.path,'/out/tree/css/main-MEY33T5W.css')
  assert.equal(js.path,'/out/tree/js/main-DSRATBDY.js')
  assert.equal(style.text,'/* src/v.css */\na {\n  color: red;\n}\n')
  assert.equal(js.text,'// src/main.js\nconsole.log(7);\n')
  const [same,changed]=render('blue')
  assert.equal(same.path,js.path)
  assert.notEqual(changed.path,style.path)
})

test('split entries keep stylesheet URLs and metafile links after extension remapping',()=>{
  const files={'src/main.js':'import "./v.css"; mark(1)','src/alt.js':'import "./w.css";mark(2)',
    'src/w.css':'h1{color:red}','src/v.css':'a{background:url(./image.data)}','src/image.data':'X'}
  const {outputFiles,metafile}=buildSync({bundle:true,write:false,format:'esm',outdir:'/out',files,
    loader:{'.data':'file'},entryPoints:['src/main.js','src/alt.js'],metafile:true,splitting:true,
    entryNames:'tree/[ext]/[name]',assetNames:'assets[dir]/[name]',outExtension:{'.js':'.mjs','.css':'.style'}})
  assert.deepEqual(outputFiles.map(x=>x.path),['/out/assets/image.data','/out/tree/mjs/main.mjs',
    '/out/tree/mjs/alt.mjs','/out/tree/style/main.style','/out/tree/style/alt.style'])
  assert.equal(metafile.outputs['out/tree/mjs/main.mjs'].cssBundle,'out/tree/style/main.style')
  assert.equal(metafile.outputs['out/tree/mjs/alt.mjs'].cssBundle,'out/tree/style/alt.style')
  assert.match(outputFiles[3].text,/url\("\.\.\/\.\.\/assets\/image\.data"\)/)
  const values=[]
  for(const script of outputFiles.slice(1,3)) Function('mark',script.text)(n=>values.push(n))
  assert.deepEqual(values,[1,2])
})

test('alias replacements and explicit output stems must not contain NUL bytes',()=>{
  const files={'main.js':'import "kit"','lib.js':'print(1)'}
  for(const alias of [{'kit\0':'./lib.js'}, {kit:'./lib.js\0'}])
    assert.throws(()=>make({files,entryPoints:['main.js'],alias}),/Invalid package alias/)
  assert.throws(()=>make({files,entryPoints:[{in:'lib.js',out:'a\0b'}]}),/Invalid output path/)
})
