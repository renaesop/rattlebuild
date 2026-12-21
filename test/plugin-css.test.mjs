import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from '../index.mjs'

async function requests(contents,loader='css') {
  const seen=[]
  await build({
    stdin:{contents,loader,resolveDir:'/virtual'},
    bundle:true,write:false,
    plugins:[{name:'demo',setup(b) {
      b.onResolve({filter:/.*/},args=>{
        seen.push([args.kind,args.path])
        return {path:args.path,external:true}
      })
    }}],
  })
  return seen
}

test('CSS import URLs are resolved once, ahead of declaration URLs',async()=>{
  const source='/*! π */ @import url( "base.css" ) layer(core) supports(display: grid) screen;'+
    '@import "print.css" print; .图标{background-image:image-set(url(icons/a.png) 1x, URL("icons/b.png") 2x)}'
  assert.deepEqual(await requests(source),[
    ['import-rule','base.css'],['import-rule','print.css'],
    ['url-token','icons/a.png'],['url-token','icons/b.png'],
  ])
})

test('CSS names and paths are decoded after tokenization',async()=>{
  const source='@\\69mport u\\72l("co\\72 e.css"); .a{--icon:u\\72l(art\\ work\\).svg);'+
    'background:url("图\\26 标.png");mask:URL(icons/\\000073 tar.svg)}'
  assert.deepEqual(await requests(source),[
    ['import-rule','core.css'],['url-token','art work).svg'],
    ['url-token','图&标.png'],['url-token','icons/star.svg'],
  ])
})

test('composes from strings and URLs is local to CSS modules',async()=>{
  const source='.a{composes:base extra from "base.css";background:url(art.png)}'+
    '.b{composes:shared from global;composes:c from url(shared.css)}'
  assert.deepEqual(await requests(source,'local-css'),[
    ['composes-from','base.css'],['url-token','art.png'],['composes-from','shared.css'],
  ])
  assert.deepEqual(await requests('.a{composes:base from "base.css";background:url(art.png)}'),
    [['url-token','art.png']])
})

test('strings, comments, selector tests and invalid imports do not start resolution',async()=>{
  const source='/* url(fake.png) */ @supports (background:url(probe.png)){'+
    'a[data-hint="url(selector.png)"]{content:"url(string.png)";background:url(real.png)}}'+
    '@import "late.css";@media screen{@import url(nested.css);.b{mask:url(mask.svg)}}'
  assert.deepEqual(await requests(source),[['url-token','real.png'],['url-token','mask.svg']])
})

test('composes-like strings in custom properties cannot declare a module dependency',async()=>{
  const source='.a{--snippet:{composes:b from "literal.css";};content:"composes:x from fake";'+
    'composes:shared from global;composes:main from "real.css"}'
  assert.deepEqual(await requests(source,'local-css'),[['composes-from','real.css']])
})

test('CSS module composition requires single-class selectors, including in groups',async()=>{
  const source='article{composes:a from "tag.css"}.a.b{composes:b from "two.css"}'+
    '.a{.b{composes:c from "nested.css"}}@font-face{composes:d from "font.css"}'+
    '@media screen{.a,:local(.b){COMPOSES:shared FROM "theme.css" !important}}'
  assert.deepEqual(await requests(source,'local-css'),[['composes-from','theme.css']])
})

test('CSS comments and semicolons stay inside their token boundaries',async()=>{
  const source='@layer defaults;@import/**/url("one;two.css"/**/) layer(defaults);'+
    '.a{--url:url("x;y.svg" /* space */);background:url(not valid);mask:url (ignored.svg)}'
  assert.deepEqual(await requests(source),[['import-rule','one;two.css'],['url-token','x;y.svg']])
})
