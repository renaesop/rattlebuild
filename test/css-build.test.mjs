import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from '../index.mjs'

async function cssBundle(contents,files={},rewrites={},loader='css') {
  const result=await build({
    stdin:{contents,loader,resolveDir:'/virtual'},bundle:true,write:false,minifyWhitespace:true,
    plugins:[{name:'styles',setup(b){
      b.onResolve({filter:/.*/},args=>{
        if(Object.hasOwn(rewrites,args.path)) return {...rewrites[args.path],external:true}
        if(Object.hasOwn(files,args.path)) return {path:args.path,namespace:'style'}
      })
      b.onLoad({filter:/.*/,namespace:'style'},args=>({contents:files[args.path],loader:'css'}))
    }}],
  })
  assert.deepEqual(result.warnings,[])
  return result.outputFiles[0].text
}

test('media and supports guard imported layer creation and its contents',async()=>{
  const source='@import "theme" layer(core) supports(display:grid) screen, print;.a{color:blue}'
  assert.equal(await cssBundle(source,{theme:'@charset "UTF-8";.b{color:red}'}),
    '@charset "UTF-8";@media screen,print{@supports (display:grid){@layer core{.b{color:red}}}}.a{color:blue}')
  assert.equal(await cssBundle('@import "empty" layer(base) print;@import "empty" layer;',{empty:''}),
    '@media print{@layer base;}')
})

test('CSS inlining keeps repeated imports in order under their own conditions',async()=>{
  const source='@import "theme" layer screen;@import "other";@import "theme" print;'
  assert.equal(await cssBundle(source,{theme:'.a{color:red}',other:'.a{color:green}'}),
    '@media screen{@layer{.a{color:red}}}.a{color:green}@media print{.a{color:red}}')
})

test('rewritten CSS imports and asset URLs preserve query strings and delimiters',async()=>{
  const source='@import url("theme") layer(core) supports(display:grid) print;图{mask:url(old)}'
  assert.equal(await cssBundle(source,{},{
    theme:{path:'https://cdn.example/new theme.css',suffix:'?v=1'},
    old:{path:'icons/new).svg',suffix:'#mark'},
  }),'@import"https://cdn.example/new theme.css?v=1"layer(core)supports(display:grid)print;图{mask:url(icons/new\\).svg#mark)}')
})

test('external CSS imports are hoisted out of nested sheets ahead of local rules',async()=>{
  const files={a:'a{color:red}',b:'@import "external";b{color:green}'}
  const source='@layer base;@import "a";@import "b" print;'
  assert.equal(await cssBundle(source,files,{external:{path:'https://example.org/base.css'}}),
    '@layer base;@import"https://example.org/base.css"print;a{color:red}@media print{b{color:green}}')
})

test('unsupported local module composition cannot insert rules inside a declaration',async()=>{
  const source='.a{composes:base from "theme";color:red}'
  await assert.rejects(cssBundle(source,{theme:'.base{color:blue}'},{},'local-css'),/composes/i)
})

test('nested external conditions preserve both lists and reject loss of a relative URL base',async()=>{
  const files={theme:'@import "external" screen;'}
  const source='@import "theme" (min-width:1px);'
  assert.equal(await cssBundle(source,files,{external:{path:'https://cdn.example/theme.css'}}),
    '@import"data:text/css;base64,QGltcG9ydCAiaHR0cHM6Ly9jZG4uZXhhbXBsZS90aGVtZS5jc3MiIHNjcmVlbjs="(min-width:1px);')
  await assert.rejects(cssBundle(source,files,{external:{path:'./theme.css'}}),/absolute external URL/)
})

test('bundled CSS assets use their loader and keep the resource fragment',async()=>{
  const result=await build({
    stdin:{contents:'a{mask:url(mark.svg)}',loader:'css',resolveDir:'/virtual'},
    bundle:true,write:false,minifyWhitespace:true,
    plugins:[{name:'icons',setup(b){
      b.onResolve({filter:/^mark\.svg$/},()=>({path:'icon.svg',namespace:'icon',suffix:'#badge'}))
      b.onLoad({filter:/.*/,namespace:'icon'},()=>({contents:'<svg/>',loader:'dataurl'}))
    }}],
  })
  assert.equal(result.outputFiles[0].text,'a{mask:url(data:image/svg+xml;base64,PHN2Zy8+#badge)}')
})
