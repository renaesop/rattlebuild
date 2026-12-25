import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform} from '../index.mjs'

const css = (source, options) => transform(source, {loader:'css', ...options})

test('scope roots and limits use selector spacing, including descendant pseudo-classes', async () => {
  const source = '@scope (.post :hover) to (.limit :is(.x,.y)) {p{color:red}}'
  const result = await css(source)
  assert.equal(result.code, '@scope (.post :hover) to (.limit :is(.x, .y)) {\n  p {\n    color: red;\n  }\n}\n')
  assert.deepEqual(result.warnings, [])
  assert.equal((await css(source, {minify:true})).code, '@scope(.post :hover)to (.limit :is(.x,.y)){p{color:red}}\n')
  assert.equal((await css('@scope (.box > .link:hover) to (.end) {}')).code,
    '@scope (.box > .link:hover) to (.end) {\n}\n')
  for (const [input, message] of [
    ['@scope main {}','Expected "{" but found "main"'],
    ['@scope to aside {}','Expected "(" but found "aside"'],
    ['@scope (main) to section {}','Expected "(" but found "section"'],
    ['@scope (main) to (aside) extra {}','Expected "{" but found "extra"'],
  ]) assert.deepEqual((await css(input)).warnings.map(w => w.text), [message], input)
})

test('declarations recover at the next top-level semicolon without consuming nested values', async () => {
  const input = 'a { !; ignored; (;prop: v;); color: teal; --data:[x {}] }'
  const {code, warnings} = await css(input)
  assert.equal(code, 'a {\n  !;\n  ignored;\n  (;prop: v;);\n  color: teal;\n  --data:[x {}] ;\n}\n')
  assert.deepEqual(warnings.map(w => w.text), [
    'Expected identifier but found "!"','Expected ":"','Expected identifier but found "("',
  ])
  const nested = await css('a { & b, c { padding: 0 } @media screen {color:green} z-index:1 }')
  assert.deepEqual(nested.warnings, [])
  assert.equal(nested.code, 'a {\n  & b,\n  c {\n    padding: 0;\n  }\n  @media screen {\n    color: green;\n  }\n  z-index: 1;\n}\n')
})

test('selector recovery keeps adjacent tokens distinct and preserves following rules', async () => {
  const result=await css('a/**/b{} .broken,{} .ok{margin:0}',{minify:true,preserveCSSSemantics:true})
  assert.equal(result.code,'a/**/b{}.broken,{}.ok{margin:0}\n')
  assert.deepEqual(result.warnings.map(w => w.text),['Unexpected "b"','Unexpected "{"'])
  assert.equal((await css('a/**/.x {}')).warnings.length,0)
  assert.deepEqual((await css('a{custom() {}}')).warnings.map(w=>w.text),['Unexpected "custom("'])
  const extra=await css('a{} } b{} c{}')
  assert.equal(extra.code,'a {\n}\n} b {\n}\nc {\n}\n')
  assert.deepEqual(extra.warnings.map(w => w.text),['Unexpected "}"'])
  assert.equal(extra.warnings[0].location.column,4)
  await assert.rejects(css('x { color: var(--tone] }'),SyntaxError)
})

test('statement and block rules give separate EOF diagnostics at original offsets', async () => {
  const {warnings,code}=await css('@layer ui.widgets')
  assert.equal(code,'@layer ui.widgets;\n')
  assert.equal(warnings[0].text,'Expected ";" but found end of file')
  assert.equal(warnings[0].location.column,17)
  assert.equal(warnings[0].location.length,0)
  assert.deepEqual((await css('@import url("theme.css" extra')).warnings.map(w => w.text),
    ['Expected URL token but found "url("','Expected ")" to go with "("'])
  assert.deepEqual((await css('@layer a b')).warnings.map(w => w.text),['Unexpected "b"','Expected ";" but found end of file'])
  assert.deepEqual((await css('@media print')).warnings.map(w => w.text),['Expected "{" but found end of file'])
  assert.equal((await css('@media print')).code,'@media print {\n}\n')
  assert.deepEqual((await css('@media print {body}')).warnings.map(w => w.text),['Unexpected "}"'])
  assert.deepEqual((await css('@media print {body {color: red}}')).warnings,[])
})

test('keyframe recovery distinguishes unfinished steps from missing block closers', async () => {
  const step=await css('@keyframes fade { 20%')
  assert.equal(step.code,'@keyframes fade { 20% }\n')
  assert.deepEqual(step.warnings.map(w=>w.text),['Expected "{" but found end of file'])
  const missing=await css('@keyframes fade { 20% {')
  assert.equal(missing.code,'@keyframes fade { 20% {} }\n')
  assert.deepEqual(missing.warnings.map(w=>w.text),['Expected "}" to go with "{"'])
  assert.equal(missing.warnings[0].notes[0].location.column,22)
  assert.deepEqual((await css('@keyframes fade {from {opacity:0} 90% {opacity:1}}')).warnings,[])
})

test('a bad CSS string ends at a newline and preserves the next declaration in both modes', async () => {
  for (const newline of ['\r','\n','\r\n','\f']) {
    const source='a{content:"broken'+newline+' color: teal; width: 1px}'
    const {code,warnings}=await css(source)
    assert.equal(code,'a {\n  content: "broken\n  color: teal;\n  width: 1px;\n}\n')
    assert.deepEqual(warnings.map(w=>w.text),['Unterminated string token'])
    assert.equal((await css(source,{minify:true})).code,'a{content:"broken\ncolor: teal;width:1px}\n')
  }
  assert.equal((await css('a{content:"a\\\nb"}')).code,'a {\n  content: "ab";\n}\n')
  await assert.rejects(css('a{src:url("missing)}'),SyntaxError)
})

test('group rules allow declarations between nested selectors', async () => {
  const result=await css('@media print{a{} margin:0; b{}}')
  assert.equal(result.code,'@media print {\n  a {\n  }\n  margin: 0;\n  b {\n  }\n}\n')
  assert.deepEqual(result.warnings,[])
})

test('attribute recovery terminates at the rule block and leaves custom data alone', async () => {
  const result=await css('a[disabled {}')
  assert.equal(result.code,'a[disabled] {\n}\n')
  assert.deepEqual(result.warnings.map(w => w.text),['Expected "]" to go with "["'])
  assert.equal(result.warnings[0].notes[0].location.column,1)
  assert.equal(result.warnings[0].location.column,11)
  assert.equal((await css('a{--x:[foo {}]}')).code,'a {\n  --x:[foo {}];\n}\n')
  assert.equal((await css('@unknown [x {}];')).code,'@unknown [x {}];\n')
})

test('bad unquoted URLs consume to an unescaped terminator without becoming a valid URL', async () => {
  const result=await css('a{background:url(bad value\\) ; tail);color:teal}')
  assert.equal(result.code,'a {\n  background: url(bad value\\) ; tail);\n  color: teal;\n}\n')
  assert.equal(result.warnings.length,1)
  const truncated=await css('a {src:url(x }')
  assert.equal(truncated.code,'a {\n  src: url(x };\n}\n')
  assert.deepEqual(truncated.warnings.map(w => w.text),[
    'Expected ")" to end URL token','Expected "}" to go with "{"',
  ])
  assert.equal((await css('a{src:url(a\\ b)}')).code,'a {\n  src: url(a\\ b);\n}\n')
})

test('property suggestions cover a single typo and never rewrite the source declaration', async () => {
  const result=await css('a{z-idnex:1;colro:red;widt:1px;x-index:3}')
  assert.equal(result.code,'a {\n  z-idnex: 1;\n  colro: red;\n  widt: 1px;\n  x-index: 3;\n}\n')
  assert.deepEqual(result.warnings.map(w => w.location.suggestion),['z-index','color','width','z-index'])
  assert.equal(result.warnings[0].id,'unsupported-css-property')
  assert.equal(result.warnings[0].text,'"z-idnex" is not a known CSS property')
  assert.equal(result.warnings[0].notes[0].text,'Did you mean "z-index" instead?')
  assert.equal(result.warnings[0].notes[0].location,null)
  assert.deepEqual((await css('a{--index:1;order:0;-x-order:auto;Z-Index:1;alt:"text";unknown:1}')).warnings,[])
})

test('an unterminated comment rejects with retained CSS diagnostics and the opener location', async () => {
  await assert.rejects(css('a{color:red}\n/* missing', {sourcefile:'site.css'}), error => {
    assert.ok(error instanceof SyntaxError)
    assert.equal(error.partialCode, 'a {\n  color: red;\n}\n')
    assert.equal(error.errors.length,1)
    assert.equal(error.errors[0].text,'Expected "*/" to terminate multi-line comment')
    assert.equal(error.errors[0].location.line,2)
    assert.equal(error.errors[0].location.column,10)
    assert.equal(error.errors[0].location.length,0)
    assert.equal(error.errors[0].notes[0].text,'The multi-line comment starts here:')
    assert.equal(error.errors[0].notes[0].location.file,'site.css')
    assert.equal(error.errors[0].notes[0].location.column,0)
    assert.equal(error.errors[0].notes[0].location.length,2)
    return true
  })
  await assert.rejects(css('.x,{}'.repeat(130) + '/*'), SyntaxError)
  await assert.rejects(css('/*'), SyntaxError)
  assert.deepEqual((await css('a{}')).warnings,[])
})
