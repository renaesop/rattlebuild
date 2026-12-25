import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function render(entry,files={},extra={}){
  return buildSync({files:{'main.css':entry,...files},entryPoints:['main.css'],write:false,
    bundle:true,minifyWhitespace:true,charset:'utf8',...extra})
}
function css(...args){
  const result=render(...args)
  assert.deepEqual(result.warnings,[])
  return result.outputFiles[0].text
}
const pair={'a.css':'p{color:red}','b.css':'p{color:blue}'}

test('one UTF-8 marker precedes all imports, legal comments and nested conditions',()=>{
  const text=css('@import "./theme.css" layer(a);@import "./b.css";',{
    'theme.css':'\uFEFF \n@charset "UTF-8";@import "https://cdn.example/x";p{color:red}',
    'b.css':'/*! 注 */\n@charset "utf-8";q{content:"@charset"}'
  })
  assert.ok(text.startsWith('@charset "UTF-8";@import"https://cdn.example/x"layer(a);'))
  assert.equal(text.match(/@charset "/g).length,1)
  assert.match(text,/\/\*! 注 \*\//)
  assert.ok(text.includes('q{content:"@charset"}'))
  assert.ok(text.includes('@layer a{p{color:red}}'))
})

test('charset warnings refer to the original declaring sheet and do not consume lookalikes',()=>{
  const result=render('@import "./a.css";',{'a.css':'  @charset "legacy";a{color:red}'})
  assert.equal(result.outputFiles[0].text,'@charset "UTF-8";a{color:red}')
  assert.deepEqual(result.warnings.map(w=>[w.text,w.location.file,w.location.column]),
    [['"UTF-8" will be used instead of unsupported charset "legacy"','a.css',11]])
  assert.equal(css('/* @charset "UTF-8"; */ p{content:"@charset"}'),'p{content:"@charset"}')
  assert.ok(render('p{color:red}@charset "utf-8";').warnings.length)
})

test('repeated external imports use their resolved path, suffix and full condition stack',()=>{
  const a='@import "https://cdn.example/a.css"'
  const b='@import "https://cdn.example/b.css";'
  assert.equal(css(a+' print;'+b+a+';'+a+' screen;'),
    '@import"https://cdn.example/b.css";@import"https://cdn.example/a.css";@import"https://cdn.example/a.css"screen;')
  assert.equal(css('@import "./a.css" screen;@import "./a.css" print;',{'a.css':a+';'}),
    '@import"https://cdn.example/a.css"screen;@import"https://cdn.example/a.css"print;')
  assert.equal(css(a+';@import "https://cdn.example/a.css?theme";'),
    '@import"https://cdn.example/a.css";@import"https://cdn.example/a.css?theme";')
})

test('duplicated named imports keep first layer position and last rule position',()=>{
  const a='@import "a.css" layer(first);',b='@import "b.css" layer(last);'
  assert.equal(css(a+b+a,pair),'@layer first;@layer last{p{color:blue}}@layer first{p{color:red}}')
  assert.equal(css(a+a,pair),'@layer first{p{color:red}}')
  assert.equal(css(a+b+a+b,pair),'@layer first;@layer last;@layer first{p{color:red}}@layer last{p{color:blue}}')
  assert.equal(css('@import "a.css" layer(first) print;'+a,pair),
    '@media print{@layer first;}@layer first{p{color:red}}')
})

test('named layers inside a discarded sheet retain their nested names',()=>{
  const a='@import "a.css";',b='@import "b.css";'
  const f={'a.css':'@layer first{@layer one,two.three;p{color:red}}','b.css':'@layer last{p{color:blue}}'}
  assert.equal(css(a+b+a,f),'@layer first,first.one,first.two.three;@layer last{p{color:blue}}@layer first{@layer one,two.three;p{color:red}}')
  assert.equal(css(a+b+a+b,f),'@layer first,first.one,first.two.three,last;@layer first{@layer one,two.three;p{color:red}}@layer last{p{color:blue}}')
})

test('a later weaker guard covers the earlier rule only in the same layer',()=>{
  const a='@import "a.css" layer(ui) supports(display:grid) screen;'
  const b='@import "a.css" layer(ui) screen;'
  const c='@import "a.css" layer(other) screen;'
  assert.equal(css(a+b+c,pair),'@media screen{@supports (display:grid){@layer ui;}}@media screen{@layer ui{p{color:red}}}@media screen{@layer other{p{color:red}}}')
  assert.equal(css('@import "a.css" print;@import "a.css" screen;',pair),
    '@media print{p{color:red}}@media screen{p{color:red}}')
})

test('anonymous layers stay grouped and important priority survives repeated imports',()=>{
  const a='@import "a.css" layer;',b='@import "b.css" layer;'
  const files={'a.css':'@import "./x.css";a{color:red!important}','x.css':'x{margin:0}','b.css':'a{color:blue!important}'}
  assert.equal(css(a+b+a,files),'@layer{x{margin:0}a{color:red!important}}@layer{a{color:blue!important}}@layer{x{margin:0}a{color:red!important}}')
  assert.throws(()=>css(a,{'a.css':'@import "https://cdn.example/x";p{color:red}'}),/anonymous layer/)
})

test('separate entries preserve their own ordering without leaking previously seen layers',()=>{
  const a='@import "a.css" layer(first);',b='@import "b.css" layer(last);'
  const result=render(a+b+a,{...pair,'other.css':b+a+b},{entryPoints:['main.css','other.css'],outdir:'out'})
  assert.deepEqual(result.outputFiles.map(f=>f.text),[
    '@layer first;@layer last{p{color:blue}}@layer first{p{color:red}}',
    '@layer last;@layer first{p{color:red}}@layer last{p{color:blue}}'
  ])
})

test('deduplicate individual minified rules across files after URL rewriting',()=>{
  const entry='@import "./x/a.css";@import "./y/b.css";'
  const files={'x/a.css':'a{color:red}p{color:green}q{background:url(./a.img)}',
    'y/b.css':'p{color:blue}a{color:red}q{background:url(./a.img)}','x/a.img':'one','y/a.img':'two'}
  const text=css(entry,files,{loader:{'.img':'base64'},minifySyntax:true})
  assert.equal(text,'p{color:green}q{background:url(data:application/octet-stream;base64,b25l)}p{color:#00f}a{color:red}q{background:url(data:application/octet-stream;base64,dHdv)}')
  assert.equal(css(entry,files,{loader:{'.img':'base64'}}).match(/a\{color:red\}/g).length,2)
})

test('top-level rule pruning does not strip legal comments, separate layers or unequal guards',()=>{
  const content='/*! legal */@layer a{p{color:red}}@media print{p{color:red}}'
  const other='@layer b{p{color:red}}@media screen{p{color:red}}'
  const text=css('@import "a.css";@import "b.css";',{'a.css':content,'b.css':other},{minifySyntax:true})
  assert.ok(text.includes('/*! legal */'))
  assert.ok(text.includes('@layer a{')&&text.includes('@layer b{'))
  assert.ok(text.includes('@media print{')&&text.includes('@media screen{'))
})

test('a repeated external sheet in anonymous layers could contain important rules',()=>{
  const a='@import "https://cdn.example/a" layer;',b='@import "https://cdn.example/b" layer;'
  assert.equal(css(a+b+a),'@import"https://cdn.example/a"layer;@import"https://cdn.example/b"layer;@import"https://cdn.example/a"layer;')
})

test('a root media rule only subsumes an adjacent identical descendant rule under the same guard',()=>{
  const opt={minifySyntax:true,preserveCSSSemantics:true}
  const a='@media screen{a{color:red}}'
  const b='@media screen{& a{color:red}}'
  assert.equal(css(a+b,{},opt),a)
  assert.equal(css(b,{},opt),b)
  assert.equal(css(a+'@media print{& a{color:red}}',{},opt),a+'@media print{& a{color:red}}')
  assert.equal(css(a+'@media screen{& > a{color:red}}',{},opt),a+'@media screen{&>a{color:red}}')
  assert.equal(css(a+'@media screen{& a{color:blue}}',{},opt),a+'@media screen{& a{color:#00f}}')
  assert.equal(css(a+'p{margin:0}'+b,{},opt),a+'p{margin:0}'+b)
})

test('source comments before the first surviving CSS rule stay together',()=>{
  const opts={minifySyntax:true,minifyWhitespace:false}
  const files={'a.css':'a{color:red}','b.css':'a{color:red}'}
  assert.equal(css('@import "a.css";@import "b.css";',files,opts),
    '/* a.css */\n/* b.css */\na {\n  color: red;\n}\n\n/* main.css */\n')
})
