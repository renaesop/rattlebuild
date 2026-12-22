import test from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {mkdtempSync,mkdirSync,symlinkSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildSync} from '../index.mjs'

const css=(files,options={})=>buildSync({files,entryPoints:['src/app.css'],outdir:'out',bundle:true,write:false,...options})
const moduleOptions={loader:{'.local-css':'local-css','.global-css':'global-css'}}
test('CSS module names follow the basename and compound selectors retain one leading type',()=>{
  const result=css({
    'src/app.css':'@import "./theme.global-css";@import "./theme.local-css";',
    'src/theme.global-css':'.card:global(article) {color:red}div:local(span.title){color:blue}',
    'src/theme.local-css':'.title:local(section){color:green}div:global(span.title){color:black}',
  },moduleOptions)
  const text=result.outputFiles[0].text
  assert.match(text,/article\.card \{/)
  assert.match(text,/div:is\(span\)\.theme_title \{/)
  assert.match(text,/section\.theme_title2 \{/)
  assert.match(text,/div:is\(span\)\.title \{/)
  const complex=css({'src/app.css':'@import "./theme.local-css";',
    'src/theme.local-css':'.outer :global(div){x:1}.outer:global(div,span){x:2}div:global(span .x){x:3}'},moduleOptions)
  assert.match(complex.outputFiles[0].text,/\.theme_outer div \{/)
  assert.match(complex.outputFiles[0].text,/\.theme_outer:is\(div, span\)/)
  assert.match(complex.outputFiles[0].text,/div:is\(span \.x\)/)
})

test('a composition warning explains which class and property may change order',()=>{
  const {warnings}=css({'src/app.css':'.card{composes:title from "./part.css";zoom:2}','src/part.css':'.title{zoom:1}'},
    {loader:{'.css':'local-css'}})
  assert.equal(warnings.length,1)
  const [w]=warnings
  assert.deepEqual(w.notes.map(n=>n.location?.file),['src/part.css','src/app.css',undefined])
  assert.equal(w.notes[2].text,'The specification of "composes" does not define an order when class declarations from separate files are composed together. The value of the "zoom" property for "card" may change unpredictably as the code is edited. Make sure that all definitions of "zoom" for "card" are in a single file.')
})

const source='a {\n  color: red;\n}\n'
const mapped=(files,options)=>css(files,{sourcemap:'external',...options})
const readMap=r=>JSON.parse(r.outputFiles.find(x=>x.path.endsWith('.map')).text)
const linked=source+'/*# sourceMappingURL=maps/style.map */'
const input='{"version":3,"sources":["file:///out/original%20name.scss","/out/b.scss"],"names":["rule"],"sourcesContent":["first","second"],"mappings":"AAEGA;ACGH"}'
test('CSS composes input map positions and rebases both absolute path and file URL sources',()=>{
  for(const files of [
    {'src/app.css':linked,'src/maps/style.map':input},
    {'src/app.css':source+'/*# sourceMappingURL=data:application/json;charset=utf-8,'+encodeURIComponent(input)+' */'}
  ]){
    const data=readMap(mapped(files))
    assert.deepEqual(data.sources,['original name.scss','b.scss'])
    assert.deepEqual(data.sourcesContent,['first','second'])
    assert.deepEqual(data.names,['rule'])
    const reader=new SourceMap(data)
    for(const [row,file,line,col] of [[1,'original name.scss',2,3],[2,'b.scss',5,0]]) {
      const p=reader.findEntry(row,2)
      assert.deepEqual([p.originalSource,p.originalLine,p.originalColumn],[file,line,col])
    }
    assert.equal(readMap(mapped(files,{sourcesContent:false})).sourcesContent,undefined)
  }
})

test('CSS source map requests use the trailing comment and stay in the source provider',()=>{
  for(const content of [
    'a { content:"/*# sourceMappingURL=spy.map */"; }',
    '/*# sourceMappingURL=spy.map */a{color:red}',
    source+'/*# sourceMappingURL=../../spy.map */',
    source+'/*# sourceMappingURL=https://example.invalid/spy.map */',
    source+'/*# sourceMappingURL=//example.invalid/spy.map */',
    source+'/*# sourceMappingURL=%2fspy.map */',
    source+'/*# sourceMappingURL=spy.map */ /*# sourceMappingURL=data:application/json,%7B%7D */',
  ]) {
    const reads=[]
    mapped({'src/app.css':content},{readFile:name=>reads.push(name) && undefined})
    assert.equal(reads.some(name=>name.includes('spy.map')),false)
  }
  const result=mapped({'src/app.css':linked,'src/maps/style.map':'invalid'})
  assert.equal(result.warnings[0].id,'invalid-source-mappings')
  assert.deepEqual(readMap(result).sources,['../src/app.css'])
  assert.throws(()=>mapped({'src/app.css':linked,'src/maps/style.map':'invalid'},
    {logOverride:{'invalid-source-mappings':'error'}}),/Invalid input source map/)
})

test('a linked CSS map cannot follow a symlink out of the working directory',t=>{
  const dir=mkdtempSync(join(tmpdir(),'cssmap-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=join(dir,'project')
  mkdirSync(join(root,'src'),{recursive:true})
  writeFileSync(join(dir,'outside.map'),input)
  writeFileSync(join(root,'src/app.css'),source+'/*# sourceMappingURL=app.map */')
  symlinkSync('../../outside.map',join(root,'src/app.map'))
  const result=mapped(undefined,{absWorkingDir:root})
  assert.equal(result.warnings[0].id,'missing-source-map')
  assert.deepEqual(readMap(result).sources,['../src/app.css'])
})

test('labels for empty CSS imports do not extend the generated mappings',()=>{
  const result=mapped({'src/app.css':'@import "./theme.css";','src/theme.css':'a{color:red}'})
  assert.equal(result.outputFiles.find(f=>f.path.endsWith('.css')).text,
    '/* src/theme.css */\na {\n  color: red;\n}\n\n/* src/app.css */\n')
  assert.equal(readMap(result).mappings,';AAAA;AAAE,SAAM;AAAG;')
})

test('single-field input map segments advance the column but supply no original position',()=>{
  const data=readMap(mapped({
    'src/app.css':'a{color:red}/*# sourceMappingURL=test.map */',
    'src/test.map':'{"version":3,"sources":["a.scss"],"names":[],"mappings":"AAAA,E,MAAE"}',
  },{minifyWhitespace:true}))
  assert.equal(data.mappings,'AAAA,EAAA,MAAE,GAAA')
})
