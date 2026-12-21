import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform,transformSync,printParsed,buildSync} from '../index.mjs'

const css=(source,options)=>transformSync(source,{loader:'css',...options}).code

test('public CSS transforms finish non-empty minified output with one LF for every target',async()=>{
  for(const target of [undefined,'es6','node8','chrome80','chrome8']){
    const options={loader:'css',minify:true,target}
    const expected=target==='chrome8'?'div{color:rgba(170,187,204,.867)}\n':'div{color:#abcd}\n'
    assert.equal((await transform('div { color: #abcd }',options)).code,expected)
    assert.equal(transformSync('div { color: #abcd }',options).code,expected)
  }
  assert.equal(css('a{color:red}',{minifyWhitespace:true}),'a{color:red}\n')
  assert.equal(css('a{color:red}',{minifySyntax:true}),'a {\n  color: red;\n}\n')
  assert.equal(css('a{color:red}',{minify:true,footer:'/* footer */'}),'a{color:red}\n/* footer */\n')
  assert.equal(css('a{color:red}',{minify:true,banner:'/* header */'}),'/* header */\na{color:red}\n')
  assert.equal(css('/*! Notice */a{color:red}',{minify:true,legalComments:'eof'}),'a{color:red}\n/*! Notice */\n')
  assert.equal(css('',{minify:true}),'')
  assert.equal(css('a{}',{minify:true}),'')
  assert.equal(css('/* empty */',{minifyWhitespace:true}),'')
})

test('CSS defaults to ASCII, keeps explicit UTF-8 and terminates hexadecimal escapes',async()=>{
  const source=".π:after { content: 'π' }"
  assert.equal((await transform(source,{loader:'css'})).code,'.\\3c0:after {\n  content: "\\3c0";\n}\n')
  assert.equal(css(source,{charset:'ascii'}),'.\\3c0:after {\n  content: "\\3c0";\n}\n')
  assert.equal(css(source,{charset:'utf8'}),'.π:after {\n  content: "π";\n}\n')
  assert.equal(css('.πa .雪{content:"πf🍎3"}',{minify:true}),'.\\3c0 a .\\96ea {content:"\\3c0 f\\1f34e 3"}\n')
  assert.equal(css('.π .x{content:"π"}',{minify:true}),'.\\3c0  .x{content:"\\3c0"}\n')
  assert.equal(css('.π .x{content:"π"}',{minify:true,charset:'utf8'}),'.π .x{content:"π"}\n')
  assert.equal(css('.π { color:red }',{preserveFormatting:true}),'.π { color:red }')
  assert.throws(()=>css('.π{}',{charset:'latin1'}),/charset/)
})

test('the same output contract applies to inferred CSS, global CSS and local CSS',()=>{
  const input='.π{content:"π"}'
  assert.equal(transformSync(input,{loader:'default',sourcefile:'page.css',minify:true}).code,
    '.\\3c0 {content:"\\3c0"}\n')
  assert.equal(css(input,{loader:'global-css',minify:true}),'.\\3c0 {content:"\\3c0"}\n')
  assert.equal(css(input,{loader:'local-css',sourcefile:'page.css',minify:true}),'.page_\\3c0 {content:"\\3c0"}\n')
  assert.equal(css(input,{loader:'local-css',sourcefile:'page.css',minify:true,charset:'utf8'}),'.page_π{content:"π"}\n')
})

test('standalone finalization does not alter CSS printer bytes or bundled stylesheets',async()=>{
  const source='.π{content:"π"}'
  assert.equal((await printParsed(source,{loader:'css',minifyWhitespace:true})).code,'.π{content:"π"}')
  assert.equal((await printParsed(source,{loader:'css',charset:'ascii',minifyWhitespace:true})).code,
    '.\\3c0 {content:"\\3c0"}')
  assert.equal(buildSync({stdin:{contents:source,loader:'css'},write:false,minifyWhitespace:true})
    .outputFiles[0].text,'.π{content:"π"}')
})

test('inline style escaping remains independent of engine versions and output encoding',async()=>{
  for(const platform of [undefined,'browser','node','neutral']){
    const options={loader:'css',platform}
    const plain='x {\n  y: "</style>";\n}\n'
    const escaped='x {\n  y: "<\\/style>";\n}\n'
    const input="x { y: '</style>' }"
    assert.equal((await transform(input,options)).code,platform==='node'||platform==='neutral'?plain:escaped)
    assert.equal((await transform(input,{...options,supported:{'inline-style':true}})).code,escaped)
    assert.equal((await transform(input,{...options,supported:{'inline-style':false}})).code,plain)
  }
  for(const target of ['esnext','es2020','es6','chrome999','chrome0']){
    assert.equal((await transform("x { y: '</style>' }",{loader:'css',target})).code,'x {\n  y: "<\\/style>";\n}\n')
  }
  assert.equal(css('x{content:"π</style>"}',{minify:true}),'x{content:"\\3c0<\\/style>"}\n')
})

test('escaped compound endings reserve the next significant space, even in selector lists',()=>{
  assert.equal(css('.π{color:red}'),'.\\3c0  {\n  color: red;\n}\n')
  assert.equal(css('.π,.π:hover,.π>.x,:is(.π),:nth-child(2n of .π),.π:χ{color:red}',{minifyWhitespace:true}),
    '.\\3c0 ,.\\3c0:hover,.\\3c0 >.x,:is(.\\3c0 ),:nth-child(2n of.\\3c0 ),.\\3c0:\\3c7 {color:red}\n')
  assert.equal(css('.π.x[title=雪]{--χ:π;mask:χ;content:"π"}',{minifyWhitespace:true}),
    '.\\3c0.x[title=\\96ea]{--\\3c7:\\3c0;mask:\\3c7;content:"\\3c0"}\n')
  assert.equal(css('.\\10ffff{color:red}',{minifyWhitespace:true}),'.\\10ffff{color:red}\n')
})
