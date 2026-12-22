import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'

const build=(files,options)=>buildSync({files,entryPoints:['app.js'],bundle:true,write:false,
  outdir:'out',format:'esm',metafile:true,outExtension:{'.js':'.mjs'},...options})

function load(t,output){
  const dir=mkdtempSync(join(tmpdir(),'async-import-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of output.outputFiles){
    assert.match(file.path,/^\/out\/[^/]+$/)
    const path=join(dir,file.path.slice(5))
    writeFileSync(path,file.contents)
  }
  return import(pathToFileURL(join(dir,'app.mjs')))
}

for(const splitting of [false,true])for(const minify of [false,true]){
  const options={splitting,minify}
  const mode=' split='+splitting+' minify='+minify
  test('async modules share one default-only JSON namespace for matching attributes'+mode,async t=>{
    const output=build({
      'app.js':'import * as initial from "./info.json" with {type:"json"};'+
        'const later=await import("./info.json",{with:{type:"json"}});'+
        'export const result=[initial===later,initial.default.tag,Object.keys(later),later.default["__proto__"]]',
      'info.json':'{"tag":"ok","__proto__":9}'
    },options)
    const entry=await load(t,output)
    assert.deepEqual(entry.result,[true,'ok',['default'],9])
    assert.equal(Object.keys(output.metafile.inputs).filter(x=>x.includes('info.json')).length,1)
    for(const file of output.outputFiles) assert.doesNotMatch(file.text,/\bwith\s*[:{]/)
  })
  test('async JSON imports snapshot named exports separately from the mutable default object'+mode,async t=>{
    const entry=await load(t,build({
      'app.js':'import obj,{num} from "./num.json";obj.num=8;const later=await import("./num.json");'+
        'export const result=[num,later.num,later.default.num,later.default===obj]',
      'num.json':'{"num":3}'
    },options))
    assert.deepEqual(entry.result,[3,3,8,true])
  })
  test('a lazy JS module owns its CSS and never imports CSS as a JS module'+mode,async t=>{
    const output=build({
      'app.js':'const page=await import("./page");export const result=page.status',
      'page.js':'import "./page.css";export const status=5',
      'page.css':'@import "./theme.css";body{color:black}',
      'theme.css':'main{display:block}'
    },options)
    const files=output.outputFiles
    const css=files.filter(file=>file.path.endsWith('.css'))
    assert.equal(css.length,1)
    assert.match(css[0].text,/main\s*\{[^}]*display:\s*block/)
    assert.match(css[0].text,/body\s*\{[^}]*color:\s*(black|#000)/)
    const js=css[0].path.slice(1,-4)+'.mjs'
    assert.equal(output.metafile.outputs[js].cssBundle,css[0].path.slice(1))
    if(splitting){
      assert.match(js,/^out\/page-/)
      assert.deepEqual(output.metafile.outputs['out/app.mjs'].imports,[{path:js,kind:'dynamic-import'}])
      assert.equal(output.metafile.outputs['out/app.mjs'].cssBundle,undefined)
    }
    assert.equal((await load(t,output)).result,5)
  })
}

test('invalid asynchronous JSON and CSS requests fail at build time',()=>{
  for(const splitting of [false,true]){
    assert.throws(()=>build({'app.js':'await import("./invalid.json",{with:{type:"json"}})','invalid.json':'{"x":}'},{splitting}),/JSON|Unexpected/)
    assert.throws(()=>build({'app.js':'await import("./page")','page.js':'import "./gone.css"'},{splitting}),/resolve/)
  }
})

test('a style-only lazy import is an empty JS namespace and its file assets stay in CSS',async t=>{
  const output=build({
    'app.js':'export const keys=Object.keys(await import("./route"))',
    'route.js':'import "./theme.css"',
    'theme.css':'body{background:url("./pic.svg")}',
    'pic.svg':'<svg/>'
  },{splitting:true,loader:{'.svg':'file'}})
  const css=output.outputFiles.find(f=>f.path.endsWith('.css'))
  const image=output.outputFiles.find(f=>f.path.endsWith('.svg'))
  assert.match(css.path,/^\/out\/route-[\w]+\.css$/)
  assert.match(css.text,/background: url\("\.\/pic-\w+\.svg"\)/)
  assert.equal(image.text,'<svg/>')
  assert.equal(output.outputFiles.length,4)
  const route=output.outputFiles.find(f=>f.path.startsWith('/out/route-') && f.path.endsWith('.mjs'))
  assert.equal(route.text,'export{};\n')
  const {keys}=await load(t,output)
  assert.deepEqual(keys,[])
})

test('external JSON attributes are retained when chunks import the host file',()=>{
  const output=build({
    'app.js':'export const data=await import("./ext.json",{with:{type:"json"}})'
  },{splitting:true,external:['./ext.json']})
  assert.match(output.outputFiles[0].text,/import\("\.\/ext.json", \{ with: \{ type: 'json' \} \}\)/)
})
