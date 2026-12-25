import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

const remote='@import "https://cdn.example/theme.css" layer(remote);'
const printed='@import"https://cdn.example/theme.css"layer(remote);'
function bundle(entry,files={},options={}) {
  const result=buildSync({entryPoints:['main.css'],files:{'main.css':entry,...files},bundle:true,
    write:false,minifyWhitespace:true,charset:'utf8',...options})
  assert.deepEqual(result.warnings,[])
  return result.outputFiles[0].text
}
function decoded(text) {
  return text.replace(/data:text\/css;base64,([a-z0-9+/]+=*)/gi,(_,data)=>'['+Buffer.from(data,'base64').toString('utf8')+']')
}

test('a local named layer keeps its priority ahead of a later external import',()=>{
  const local='@import "./a.css" layer(local);'
  const files={'a.css':'p{color:red!important}'}
  assert.equal(bundle(local+remote,files),'@layer local;'+printed+'@layer local{p{color:red!important}}')
  assert.equal(bundle(remote+local,files),printed+'@layer local{p{color:red!important}}')
  assert.equal(bundle(local,files),'@layer local{p{color:red!important}}')
  assert.equal(bundle(local+remote,{'a.css':''}),'@layer local;'+printed+'@layer local;')
})

test('a declaration between external imports uses a stylesheet URL and introduces no ordinary rules',()=>{
  const early='@import "https://cdn.example/first.css";'
  const files={'a.css':'@layer local{p{color:red}}'}
  const output=bundle(early+'@import "./a.css";'+remote,files)
  assert.equal(output,'@import"https://cdn.example/first.css";@import"data:text/css;base64,QGxheWVyIGxvY2FsOw==";'+
    printed+'@layer local{p{color:red}}')
})

test('nested import qualifiers preserve both the outer registration and the guarded inner layer',()=>{
  const entry='@import "./a.css" layer(outer) supports(display:grid) screen;'+remote
  const files={'a.css':'@import "./b.css" layer(inner) print;','b.css':'@layer accent{p{color:red}}'}
  assert.equal(decoded(bundle(entry,files)),
    '@import"[@media print{@layer inner{@layer accent;}}]"layer(outer)supports(display:grid)screen;'+printed+
    '@media screen{@supports (display:grid){@layer outer{@media print{@layer inner{@layer accent{p{color:red}}}}}}}'+
    '@media screen{@supports (display:grid){@layer outer;}}')
  assert.equal(bundle(entry,{'a.css':'p{color:red}'}),
    '@import"data:text/css,"layer(outer)supports(display:grid)screen;'+printed+
    '@media screen{@supports (display:grid){@layer outer{p{color:red}}}}')
})

test('sheet-local declarations and layer prefixes precede later imports even when the child is entirely local',()=>{
  const files={'a.css':'@layer first;@import "./b.css";@layer last{q{display:grid}}','b.css':'@layer middle{x{margin:0}}'}
  const entry='@import "./a.css";'+remote
  assert.equal(bundle(entry,files),'@layer first;@layer middle;@layer last;'+printed+
    '@layer first;@layer middle{x{margin:0}}@layer last{q{display:grid}}')
})

test('conditional layer declarations remain conditional in the registration sheet',()=>{
  const files={'a.css':'@media print{@supports (display:grid){@layer 蓝{p{color:red}}}}'}
  const text=decoded(bundle('@import "./a.css";'+remote,files))
  assert.equal(text,'@import"[@media print{@supports (display:grid){@layer 蓝;}}]";'+printed+
    '@media print{@supports (display:grid){@layer 蓝{p{color:red}}}}')
})

test('repeated conditions register each named layer before any corresponding external sheet',()=>{
  const first='@import "./a.css" supports(display:grid);',second='@import "./a.css" supports(display:flex);'
  const other='@import "./b.css" supports(display:flex);',last='@import "./b.css" supports(display:grid);'
  const files={'a.css':'@layer a;@import "https://cdn.example/a";','b.css':'@layer b;@import "https://cdn.example/b";'}
  const text=decoded(bundle(first+second+other+first+last+second+other+last,files,{preserveCSSSemantics:true}))
  assert.equal(text,'@import"[@layer a;]"supports(display:grid);@import"[@layer a;@layer b;]"supports(display:flex);'+
    '@import"https://cdn.example/a"supports(display:grid);@import"[@layer b;]"supports(display:grid);'+
    '@import"https://cdn.example/a"supports(display:flex);@import"https://cdn.example/b"supports(display:flex);'+
    '@import"https://cdn.example/b"supports(display:grid);')
})

test('nested data URLs preserve escapes and fragments and must not rebase relative imports',()=>{
  const entry='@import "./a.css" screen;'
  const files={'a.css':'@import "https://cdn.example/雪%20x.css#view" supports(display:grid);'}
  assert.equal(decoded(bundle(entry,files)),
    '@import"[@import "https://cdn.example/雪%20x.css#view" supports(display:grid);]"screen;')
  assert.throws(()=>bundle(entry,{'a.css':'@import "./theme.css" print;'},{external:['./theme.css']}),
    /absolute external URL/)
  assert.throws(()=>bundle('@import "./a.css" layer;',{'a.css':remote+'p{color:red}'}),/anonymous layer/)
})
