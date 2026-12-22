import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {buildSync,transformSync} from '../index.mjs'

function bundle(files,options={}) {
  return buildSync({files,entryPoints:[Object.keys(files)[0]],bundle:true,metafile:true,write:false,...options})
}

test('a JavaScript call maps the opening parenthesis and publishes a separate map record',()=>{
  const {outputFiles,metafile}=bundle({'in.js':'console.log()'},{format:'esm',outfile:'out.js',sourcemap:true})
  const [map,js]=outputFiles
  assert.equal(js.text,'// in.js\nconsole.log();\n//# sourceMappingURL=out.js.map\n')
  assert.equal(map.text,'{\n  "version": 3,\n  "sources": ["in.js"],\n  "sourcesContent": ["console.log()"],\n  "mappings": ";AAAA,QAAQ,IAAI;",\n  "names": []\n}\n')
  assert.equal(map.hash,'BIjVBRZOQ5s')
  assert.deepEqual(metafile.outputs['out.js.map'],{bytes:131,imports:[],exports:[],inputs:{}})
})

test('plain CSS maps source declaration, value and closing brace to their own columns',()=>{
  const {code,map}=transformSync('a{color:red}\n',{loader:'css',sourcemap:true,sourcefile:'simple.css'})
  assert.equal(code,'a {\n  color: red;\n}\n')
  assert.equal(map,'{\n  "version": 3,\n  "sources": ["simple.css"],\n  "sourcesContent": ["a{color:red}\\n"],\n  "mappings": "AAAA;AAAE,SAAM;AAAG;",\n  "names": []\n}\n')
  assert.equal(transformSync('p { color: #ff0000 }',{loader:'css',sourcemap:true}).code,'p {\n  color: #ff0000;\n}\n')
})

test('CSS mapping columns count UTF-16 units and skip generated banners',()=>{
  const input='a{content:"🐈";margin:1px 2px}\r\np{top:0}'
  const result=transformSync(input,{loader:'css',charset:'utf8',sourcefile:'icon.css',sourcemap:'both',
    sourceRoot:'assets/',sourcesContent:false,banner:'/* demo */',footer:'/* end */'})
  const fields=JSON.parse(result.map)
  assert.equal(fields.sourceRoot,'assets/')
  assert.equal(Object.hasOwn(fields,'sourcesContent'),false)
  assert.deepEqual(fields.sources,['icon.css'])
  const reader=new SourceMap(fields)
  for(const [line,col,expectedLine,expectedColumn] of [[1,0,0,0],[2,11,0,10],[3,0,0,15],[3,10,0,22],[5,0,1,0],[6,0,1,2]]) {
    const entry=reader.findEntry(line,col)
    assert.deepEqual([entry.originalLine,entry.originalColumn],[expectedLine,expectedColumn])
  }
  assert.match(result.code,/\/\*# sourceMappingURL=data:application\/json;base64,[A-Za-z0-9+/=]+ \*\/\n$/)
  const payload=result.code.match(/base64,([^ ]+) /)[1]
  assert.equal(Buffer.from(payload,'base64').toString(),result.map)
})

test('CSS bundle maps retain original columns after import removal and URL substitution',()=>{
  const files={'entry.css':'@import "./base";\nbody{color:red}', 'base.css':'a{background:url(./i.png);color:blue}', 'i.png':'an image'}
  const {outputFiles,metafile}=bundle(files,{sourcemap:true,outfile:'out/all.css',loader:{'.png':'dataurl'}})
  const [map,css]=outputFiles
  assert.equal(css.text,'/* base.css */\na {\n  background: url(data:image/png,an\\ image);\n  color: blue;\n}\n\n/* entry.css */\nbody {\n  color: red;\n}\n/*# sourceMappingURL=all.css.map */\n')
  const fields=JSON.parse(map.text)
  assert.deepEqual(fields.sources,['../base.css','../entry.css'])
  assert.deepEqual(fields.sourcesContent,[files['base.css'],files['entry.css']])
  const reader=new SourceMap(fields)
  for(const [row,col,file,line,original] of [[1,0,'../base.css',0,0],[2,14,'../base.css',0,13],[3,0,'../base.css',0,26],[7,0,'../entry.css',1,0],[8,9,'../entry.css',1,11]]) {
    const p=reader.findEntry(row,col)
    assert.deepEqual([p.originalSource,p.originalLine,p.originalColumn],[file,line,original])
  }
  assert.deepEqual(metafile.outputs['out/all.css'].imports,[{path:'data:image/png,an image',kind:'url-token'}])
  assert.deepEqual(metafile.inputs['i.png'],{bytes:8,imports:[]})
  assert.deepEqual(metafile.outputs['out/all.css'].inputs,{'entry.css':{bytesInOutput:23},'base.css':{bytesInOutput:66}})
})

test('JS and CSS outputs own independent maps, and only the JS file is an entry',()=>{
  const files={'main.js':'import "./a.css";log(1)','a.css':'a{color:red}'}
  const {outputFiles,metafile:{outputs}}=bundle(files,{sourcemap:'external',outfile:'build/x.js'})
  assert.deepEqual(Object.keys(outputs),['build/x.js.map','build/x.js','build/x.css.map','build/x.css'])
  assert.equal(outputs['build/x.js'].cssBundle,'build/x.css')
  assert.equal(outputs['build/x.js'].inputs['a.css'].bytesInOutput,0)
  assert.equal(outputs['build/x.css'].entryPoint,undefined)
  assert.deepEqual(outputs['build/x.css'].inputs,{'a.css':{bytesInOutput:20}})
  assert.deepEqual(JSON.parse(outputFiles[2].text).sources,['../a.css'])
  for(const f of outputFiles)assert.doesNotMatch(f.text,/sourceMappingURL=/)
})

test('CSS map modes retain an empty stylesheet and respect source omission',()=>{
  const empty=transformSync('',{loader:'css',sourcemap:true})
  assert.equal(empty.code,'')
  assert.deepEqual(JSON.parse(empty.map),{version:3,sources:[],sourcesContent:[],mappings:'',names:[]})
  const files={'main.css':'a{color:red}'}
  const r=bundle(files,{sourcemap:'inline',outfile:'app.css',sourcesContent:false,minify:true})
  assert.equal(r.outputFiles.length,1)
  assert.match(r.outputFiles[0].text,/^a\{color:red\}\n\/\*# sourceMappingURL=/)
  const data=r.outputFiles[0].text.split('base64,')[1].split(' ')[0]
  const map=JSON.parse(Buffer.from(data,'base64'))
  assert.deepEqual(map.sources,['main.css'])
  assert.equal(map.sourcesContent,undefined)
  assert.equal(new SourceMap(map).findEntry(0,8).originalColumn,8)
  assert.throws(()=>transformSync('a{}',{loader:'css',sourcemap:'linked'}),/Cannot transform with linked/)
  assert.throws(()=>bundle({'main.css':'@import "./missing";'},{sourcemap:true,outfile:'out.css'}),/Could not resolve/)
})

test('one anonymous layer keeps distinct mappings for its imported sheets',()=>{
  const files={'main.css':'@import "./other" layer;', 'other.css':'@import "./a";p{color:blue}', 'a.css':' a{color:red}'}
  const {outputFiles:[map,css]}=bundle(files,{sourcemap:true,outfile:'set.css'})
  assert.equal(css.text.split('@layer').length,2)
  const json=JSON.parse(map.text),reader=new SourceMap(json)
  assert.deepEqual(json.sources,['a.css','other.css'])
  for(const [row,col,path,column] of [[2,2,'a.css',1],[3,11,'a.css',9],[5,2,'other.css',14],[6,11,'other.css',22]]) {
    const e=reader.findEntry(row,col)
    assert.deepEqual([e.originalSource,e.originalLine,e.originalColumn],[path,0,column])
  }
})

test('CSS maps reject target rewrites that would invalidate original positions',()=>{
  for(const [source,target,detail] of [
    ['a{&:hover{color:red}}','chrome90',/nesting expansion/],
    ['a{color:#1234}','chrome50',/value lowering/],
    ['p{user-select:none}','safari10',/prefix insertion/],
  ]) {
    assert.throws(()=>transformSync(source,{loader:'css',sourcemap:true,target}),detail)
    assert.ok(transformSync(source,{loader:'css',target}).code.length)
  }
  assert.equal(JSON.parse(transformSync('a{color:red}',{loader:'css',target:'es2015',sourcemap:true}).map).mappings,'AAAA;AAAE,SAAM;AAAG;')
})
