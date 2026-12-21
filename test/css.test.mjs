import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as compiler from '../index.mjs'

async function css(source,options) {
  return (await compiler.transform(source,{loader:'css',...options})).code
}

test('rules, nested selectors and declarations print in source order',async()=>{
  const source = '.card{padding:1rem;&:hover{color:teal}margin:0}'
  assert.equal(await css(source),'.card {\n  padding: 1rem;\n  &:hover {\n    color: teal;\n  }\n  margin: 0;\n}\n')
  assert.equal(await css(source,{minify:true}),source+'\n')
  assert.equal(await css('.item :focus > a + b ~ p { margin: 0 ! IMPORTANT; }',{minify:true}),
    '.item :focus>a+b~p{margin:0!important}\n')
})

test('custom values retain whitespace and balanced blocks, including fallback tokens',async()=>{
  const src = '.a { --a: { x; y } ; --b:var(--v, ); --c: ! important ; }'
  assert.equal(await css(src),'.a {\n  --a: { x; y } ;\n  --b:var(--v, );\n  --c: !important;\n}\n')
  assert.equal(await css(src,{minify:true}),'.a{--a: { x; y } ;--b:var(--v, );--c: !important}\n')
  assert.equal(await css('@supports (--a: ) { a { color: red } }',{minify:true}),'@supports (--a: ){a{color:red}}\n')
})

test('conditionals, math, URL quoting and CSS string escapes', async()=>{
  assert.equal(await css('@import url("theme.css") layer(ui); @media (1px < width < 2px) { a { width:calc(1px + 2%); } }',{minify:true}),
    '@import"theme.css"layer(ui);@media(1px<width<2px){a{width:calc(1px + 2%)}}\n')
  assert.equal(await css('a{src:url("a b");content:"\\41 b"}'),'a {\n  src: url(a\\ b);\n  content: "Ab";\n}\n')
  assert.equal(await css('a{background:url(data:image/png;base64,QQ==);color:red}',{minify:true}),
    'a{background:url(data:image/png;base64,QQ==);color:red}\n')
  assert.equal(await css('a{--v:calc(1 + 2);color:var(--color, red)}',{preserveFormatting:true}),
    'a{--v:calc(1 + 2);color:var(--color, red)}')
})

test('CSS escapes terminate before hex digits and whitespace, including non-BMP characters',async()=>{
  assert.equal(await css('.🍎a #x {content:"🍎f";}',{charset:'ascii'}),'.\\1f34e a #x {\n  content: "\\1f34e f";\n}\n')
  assert.equal(await css('.🍎 .x{}',{charset:'ascii'}),'.\\1f34e  .x {\n}\n')
  assert.equal(await compiler.quoteCSSString('a\n0</style>'),'"a\\a 0<\\/style>"')
  assert.equal(await compiler.quoteCSSString('a"b'),"'a\"b'")
  await assert.rejects(css('a{}',{charset:'bogus'}),/charset/)
})

test('invalid delimiters, quotes and excessive nesting fail without poisoning later calls',async()=>{
  for(const input of ['a{color:url("bad)}','a{color:var(--x]}','a{--x:{broken;]', 'a{'.repeat(130)+'}'.repeat(130)]) {
    await assert.rejects(css(input), SyntaxError)
  }
  assert.equal(await css('a{b:c}'),'a {\n  b: c;\n}\n')
})

test('CSS warnings identify original UTF-8 byte locations, notes and virtual paths',async()=>{
  const source='.🍎{}\n@import "a.css";'
  const result=await compiler.transform(source,{loader:'css',sourcefile:'styles.css'})
  assert.equal(result.warnings.length,1)
  assert.equal(result.warnings[0].text,'All "@import" rules must come first')
  assert.deepEqual(result.warnings[0].location,{
    file:'styles.css',namespace:'file',line:2,column:0,length:7,lineText:'@import "a.css";',suggestion:''
  })
  assert.equal(result.warnings[0].notes[0].location.line,1)
  assert.equal(result.warnings[0].notes[0].text,'This rule cannot come before an "@import" rule')
  const {warnings}=await compiler.build({files:{'main.js':'import "./a.css";','a.css':'a{width:calc(1+ 2)}'},entryPoints:['main.js']})
  assert.equal(warnings[0].location.file,'a.css')
  assert.equal(warnings[0].location.column,14)
  assert.equal(warnings[0].text,'The "+" operator only works if there is whitespace on both sides')
  assert.equal((await compiler.transform('a{width:calc(2px + 3px)}',{loader:'css'})).warnings.length,0)
})

test('CSS string escaping, keyframe percentages and attribute selector boundaries',async()=>{
  assert.equal(await css('@keyframes slide{0%,50%{opacity:0}to{opacity:1}}'),
    '@keyframes slide {\n  0%, 50% {\n    opacity: 0;\n  }\n  to {\n    opacity: 1;\n  }\n}\n')
  assert.equal(await css('[data-x *= "sample" i] > a {display:block}',{minify:true}),'[data-x*=sample i]>a{display:block}\n')
  assert.equal(await css('a{content:"</style>"}',{minify:true}),'a{content:"<\\/style>"}\n')
  assert.equal(await css('@media (width<=48em){a+b{color:red}}'),'@media (width <= 48em) {\n  a + b {\n    color: red;\n  }\n}\n')
})

test('CSS Syntax 3 returns incomplete blocks and functions at EOF with a source note',async()=>{
  const result=await compiler.transform('a {\n  color: var(--x, red',{loader:'css',sourcefile:'a.css'})
  assert.equal(result.code,'a {\n  color: var(--x, red);\n}\n')
  assert.equal(result.warnings.length,1)
  const [warning]=result.warnings
  assert.equal(warning.text,'Expected ")" to go with "("')
  assert.equal(warning.location.line,2)
  assert.equal(warning.location.length,0)
  assert.equal(warning.location.column,21)
  assert.equal(warning.notes[0].text,'The unbalanced "(" is here:')
  assert.equal(warning.notes[0].location.column,12)
  assert.equal(warning.notes[0].location.file,'a.css')
  assert.equal(await css('a{color:red',{minify:true}),'a{color:red}\n')
  const custom=await compiler.transform('a{--x:{broken;}',{loader:'css'})
  assert.equal(custom.code,'a {\n  --x:{broken;};\n}\n')
  assert.equal(custom.warnings[0].text,'Expected "}" to go with "{"')
  assert.equal(await css('a{background:url(icon.svg'),'a {\n  background: url(icon.svg);\n}\n')
})

test('Selectors 4 treats descendant spaces, attribute namespaces, operators and flags separately',async()=>{
  assert.equal(await css('section :hover > [ns|attr ~= "value" i]{}',{minify:true}),'section :hover>[ns|attr~=value i]{}\n')
  for (const [input,message] of [
    ['[] {}','Expected identifier but found "]"'],
    ['[x i] {}','Expected "]" to go with "["'],
    ['[x ~ = "v"] {}','Expected "=" but found whitespace'],
    ['a: b {}','Expected identifier but found whitespace'],
    ['#-0 {}','Unexpected "#-0"'],
  ]) {
    const {warnings}=await compiler.transform(input,{loader:'css'})
    assert.equal(warnings[0]?.text,message,input)
  }
  assert.equal(await css('[x ~ = "v"] {}',{minify:true}),'[x ~ = "v"]{}\n')
})

test('CSS serialization keeps distinct tokens across comments and allows empty var fallbacks',async()=>{
  const input='x{--list:10/**/% ./**/5 +/**/2 #/**/id @/**/name fn/**/(x) //**/*; color:var(--none,)}'
  assert.equal(await css(input,{minify:true}),'x{--list:10/**/% ./**/5 +/**/2 #/**/id @/**/name fn/**/(x) //**/*;color:var(--none,)}\n')
  const math='x{width:calc(1px + 2px);height:calc(100% - 1rem)}'
  assert.equal(await css(math,{minifyWhitespace:true}),math+'\n')
  assert.equal(await css(math,{minify:true}),'x{width:3px;height:calc(100% - 1rem)}\n')
  assert.equal((await compiler.transform(math,{loader:'css'})).warnings.length,0)
})
