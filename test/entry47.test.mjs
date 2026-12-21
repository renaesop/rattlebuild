import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {mkdtempSync,realpathSync,rmSync,statSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {buildSync} from '../index.mjs'

const bundle=(files,opts={})=>buildSync({entryPoints:['app.js'],files,bundle:true,write:false,outdir:'out',format:'esm',...opts})
const scripts={'app.js':'#!/usr/bin/env node\r\nimport {v} from "./dep";send(v)','dep.js':'#!/usr/bin/env ignored\nexport const v=7'}

test('only the entry hashbang precedes banners, module comments and the executable wrapper',()=>{
  assert.equal(bundle(scripts).outputFiles[0].text,'#!/usr/bin/env node\n\n// dep.js\nvar v = 7;\n\n// app.js\nsend(v);\n')
  for(const format of ['esm','cjs','iife']) for(const minify of [false,true]){
    const code=bundle(scripts,{format,minify,banner:{js:'// banner'}}).outputFiles[0].text
    assert.ok(code.startsWith('#!/usr/bin/env node\n// banner\n'))
    assert.equal(code.split('#!').length,2)
    const calls=[]
    Function('send',code.slice(code.indexOf('\n')+1))(n=>calls.push(n))
    assert.deepEqual(calls,[7])
  }
  assert.doesNotMatch(bundle({...scripts,'app.js':'import {v} from "./dep";send(v)'}).outputFiles[0].text,/#!/)
  assert.equal(bundle({'app.js':'#!/usr/bin/env node'}).outputFiles[0].text,'#!/usr/bin/env node\n')
})

test('hashbang changes entry hashes and shifts mappings for a multi-line banner',()=>{
  for(const splitting of [false,true]){
    const paths=cmd=>bundle({...scripts,'app.js':'#!'+cmd+'\u2028import {v} from "./dep";send(v)'},
      {entryNames:'[name]-[hash]',splitting}).outputFiles[0].path
    assert.notEqual(paths('one'),paths('two'))
  }
  const result=bundle(scripts,{sourcemap:'external',banner:{js:'// header\n// second'}})
  const source=new SourceMap(JSON.parse(result.outputFiles.find(f=>f.path.endsWith('.map')).text))
  const text=result.outputFiles.find(f=>f.path.endsWith('.js')).text
  const prefix=text.slice(0,text.indexOf('send(')).split('\n')
  const at=source.findEntry(prefix.length-1,prefix.at(-1).length)
  assert.match(at.originalSource,/app\.js$/)
  assert.equal(at.originalLine,1)
  assert.equal(at.originalColumn,24)
})

test('only generated JS with an input hashbang gets execute bits in disk and CLI builds',{skip:process.platform==='win32'},()=>{
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'entry-mode-')))
  try {
    writeFileSync(join(cwd,'tool.js'),'#!/usr/bin/env node\nconsole.log("ok")')
    writeFileSync(join(cwd,'copy.txt'),'#!/usr/bin/env node\nconsole.log("asset")')
    writeFileSync(join(cwd,'normal.js'),'console.log("normal")')
    const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
    const mode=path=>statSync(join(cwd,path)).mode&0o111
    for(const outdir of ['node','cli']){
      if(outdir==='node') buildSync({absWorkingDir:cwd,entryPoints:['tool.js','normal.js','copy.txt'],
        loader:{'.txt':'copy'},bundle:true,write:true,outdir})
      else execFileSync(process.execPath,[cli,'tool.js','normal.js','copy.txt','--bundle','--outdir=cli','--loader:.txt=copy'],{cwd})
      assert.equal(mode(outdir+'/tool.js'),0o111&~process.umask())
      assert.equal(mode(outdir+'/normal.js'),0)
      assert.equal(mode(outdir+'/copy.txt'),0)
      assert.equal(readFileSync(join(cwd,outdir,'copy.txt'),'utf8'),'#!/usr/bin/env node\nconsole.log("asset")')
      assert.equal(execFileSync(process.execPath,[join(cwd,outdir,'tool.js')],{encoding:'utf8'}),'ok\n')
    }
  }finally{rmSync(cwd,{recursive:true,force:true})}
})

test('styles survive an unused JS bridge exactly once with their asset and without its JS side effect',()=>{
  const files={'app.js':'import {paint} from "pkg";paint()',
    'node_modules/pkg/package.json':'{"sideEffects":false}',
    'node_modules/pkg/index.js':'import unused from "./theme";export const paint=()=>send(1)',
    'node_modules/pkg/theme.js':'import "./base.css";import "./extra.css";send("unused");export default 2',
    'node_modules/pkg/base.css':'a { color: red }',
    'node_modules/pkg/extra.css':'b { background: url(./flag.bin) }',
    'node_modules/pkg/flag.bin':new Uint8Array([3,8,255])}
  const options={metafile:true,assetNames:'[name]',loader:{'.bin':'file'}}
  for(const treeShaking of [true,false]){
    const out=bundle(files,{...options,treeShaking})
    const css=out.outputFiles.find(f=>f.path.endsWith('.css'))
    assert.ok(css)
    assert.equal(css.text,'/* node_modules/pkg/base.css */\na {\n  color: red;\n}\n\n/* node_modules/pkg/extra.css */\nb {\n  background: url("./flag.bin");\n}\n')
    assert.deepEqual([...out.outputFiles.find(f=>f.path.endsWith('flag.bin')).contents],[3,8,255])
    assert.equal(out.metafile.outputs['out/app.js'].cssBundle,'out/app.css')
    const calls=[]
    Function('send',out.outputFiles.find(f=>f.path.endsWith('.js')).text)(v=>calls.push(v))
    assert.deepEqual(calls,treeShaking?[1]:['unused',1])
  }
  const plain=bundle({'app.js':'send(1)','else.css':'a{color:red}'})
  assert.equal(plain.outputFiles.length,1)
})

test('a required stylesheet has one cached empty object, including through a re-export',()=>{
  const files={'app.js':'import {get} from "./barrel";send(get()===get(),Object.keys(get()))',
    'barrel.js':'export * from "./component"',
    'component.js':'export const get=()=>require("./view.css")',
    'view.css':'p {color:red}'}
  const out=bundle(files)
  assert.equal(out.outputFiles[1].text,'/* view.css */\np {\n  color: red;\n}\n')
  const log=[]
  Function('send',out.outputFiles[0].text)((...values)=>log.push(values))
  assert.deepEqual(log,[[true,[]]])
  assert.match(out.outputFiles[0].text,/var require_view = __commonJS\(/)
})
