import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(entry, a, b, options={}) {
  const files={'entry.css':entry,'a.css':a+'@import "https://cdn.example/a";','b.css':b+'@import "https://cdn.example/b";'}
  return buildSync({entryPoints:['entry.css'],files,bundle:true,write:false,minifyWhitespace:true,preserveCSSSemantics:true,...options}).outputFiles[0].text
}
function imports(text) {
  return [...text.matchAll(/@import"([^"]+)"([^;]*);/g)].map(([,url,guard])=>[
    url.startsWith('data:text/css;base64,')?Buffer.from(url.slice(21),'base64').toString():url,guard])
}

test('a layer order statement from a later stylesheet cannot interrupt external imports',()=>{
  const entry='@import "./a.css";@import "./b.css";'
  assert.equal(bundle(entry,'@layer base;','@layer utils;'),
    '@layer base;@import"https://cdn.example/a";@import"data:text/css;base64,QGxheWVyIHV0aWxzOw==";@import"https://cdn.example/b";')
  const pretty=bundle(entry,'@layer base;','@layer utils;',{minifyWhitespace:false})
  assert.match(pretty,/@import "https:\/\/cdn.example\/a";\s*@import "data:text\/css;base64,QGxheWVyIHV0aWxzOw==";\s*@import "https:\/\/cdn.example\/b";/)
})

test('the first conditional layer declaration and the last applicable URL each keep their place',()=>{
  const entry='@import "./a.css" screen;@import "./b.css" screen;@import "./a.css" screen;'
  assert.deepEqual(imports(bundle(entry,'@layer base;','@layer utils;')),[
    ['@layer base;@layer utils;','screen'],['https://cdn.example/b','screen'],['https://cdn.example/a','screen']])
  assert.deepEqual(imports(bundle(entry,'@layer base;','@layer base;')),[
    ['@layer base;','screen'],['https://cdn.example/b','screen'],['https://cdn.example/a','screen']])
})

test('only a prior matching or broader guard in the same named layer covers a declaration',()=>{
  const entry='@import "./a.css" layer(ui);@import "./b.css" layer(ui) screen;'
  assert.deepEqual(imports(bundle(entry,'@layer base;','@layer base;')),[
    ['@layer base;','layer(ui)'],['https://cdn.example/a','layer(ui)'],['https://cdn.example/b','layer(ui)screen']])
  for(const [a,b] of [['print','screen'],['layer(a)','layer(b)'],['supports(display:grid)','supports(display:flex)'],['screen','print']]){
    const text=bundle('@import "./a.css" '+a+';@import "./b.css" '+b+';','@layer base;','@layer base;')
    assert.deepEqual(imports(text),[['@layer base;',a],['https://cdn.example/a',a],['@layer base;',b],['https://cdn.example/b',b]])
  }
})

test('do not merge a conditional layer across an external sheet or strip license comments',()=>{
  const entry='@import "./a.css" screen;@import "./b.css" screen;'
  const malformed='@layer one;@import broken;/*! license */'
  for(const [a,b] of [['@layer one;','@layer two;'],['/*! license */@layer one;','/*! license */@layer one;'],[malformed,malformed]]){
    assert.deepEqual(imports(bundle(entry,a,b)),[[a,'screen'],['https://cdn.example/a','screen'],[b,'screen'],['https://cdn.example/b','screen']])
  }
  assert.throws(()=>bundle('@import "./a.css" layer;','@layer x;',''),/anonymous layer/)
})

test('an import ending at EOF still has a layer prefix, including charset and escaped names',()=>{
  const entry='@import "https://cdn.example/a";@import "./end.css";'
  const result=prefix=>bundle(entry,'','',{legalComments:'inline',files:{'entry.css':entry,
    'end.css':prefix+'@import "https://cdn.example/b"'}})
  for(const prefix of ['@layer utils;','@layer 蓝;','@\\6c ayer utils;','/*! keep */@layer utils;']){
    const text=result('@charset "utf-8";'+prefix)
    assert.ok(text.startsWith('@charset "UTF-8";'))
    assert.deepEqual(imports(text),[['https://cdn.example/a',''],[prefix,''],['https://cdn.example/b','']])
  }
  assert.equal(result('/*! @license */'),'@import"https://cdn.example/a";/*! @license */@import"https://cdn.example/b";')
})

test('different nested guards retain each complete inner import',()=>{
  const files={
    'entry.css':'@import "./light.css" screen;@import "./dark.css" screen;',
    'light.css':'@import "./base.css" (prefers-color-scheme: light);',
    'dark.css':'@import "./base.css" (prefers-color-scheme: dark);',
    'base.css':'@layer base;@import "https://cdn.example/base";',
  }
  assert.deepEqual(imports(bundle('','','',{files})),[
    ['@import "data:text/css;base64,QGxheWVyIGJhc2U7" (prefers-color-scheme: light);','screen'],
    ['@import "https://cdn.example/base" (prefers-color-scheme: light);','screen'],
    ['@import "data:text/css;base64,QGxheWVyIGJhc2U7" (prefers-color-scheme: dark);','screen'],
    ['@import "https://cdn.example/base" (prefers-color-scheme: dark);','screen']])
})

test('a license notice alone does not create a stylesheet request under a condition',()=>{
  assert.equal(bundle('@import "./a.css" screen;','/*! @license */','',{legalComments:'inline'}),
    '/*! @license */@import"https://cdn.example/a"screen;')
})

test('a stripped UTF-8 declaration does not hide duplicate layer statements',()=>{
  const entry='@import "./a.css" screen;@import "./b.css" screen;'
  const text=bundle(entry,'@charset "utf-8";@layer base;','@layer base;')
  assert.equal(text,'@charset "UTF-8";@import"data:text/css;base64,QGxheWVyIGJhc2U7"screen;@import"https://cdn.example/a"screen;@import"https://cdn.example/b"screen;')
})

test('a narrower guard cannot cover a later unconditional declaration in either output order',()=>{
  const files={
    'first.css':'@import "./dep.css" screen;@import "./other.css";',
    'second.css':'@import "./other.css";@import "./dep.css" screen;',
    'dep.css':'@layer base;@import "https://cdn.example/a";',
    'other.css':'@layer base;@import "https://cdn.example/b";',
  }
  const result=buildSync({entryPoints:['first.css','second.css'],bundle:true,write:false,minifyWhitespace:true,preserveCSSSemantics:true,files,outdir:'out'})
  assert.deepEqual(result.outputFiles.map(x=>x.text),[
    '@import"data:text/css;base64,QGxheWVyIGJhc2U7"screen;@import"https://cdn.example/a"screen;@import"data:text/css;base64,QGxheWVyIGJhc2U7";@import"https://cdn.example/b";',
    '@layer base;@import"https://cdn.example/b";@import"https://cdn.example/a"screen;'])
})
