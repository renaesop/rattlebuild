import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const css=(input,options={})=>transformSync(input,{loader:'css',minifySyntax:true,...options})

test('reserved layer names are diagnosed before layer flattening',()=>{
  for(const name of ['initial','inherit','unset']) {
    const input='@layer foo { @layer '+name+'; }'
    for(const minifySyntax of [false,true]) {
      const {code,warnings}=css(input,{minifySyntax})
      assert.equal(code,'@layer foo {\n  @layer '+name+';\n}\n')
      assert.equal(warnings.length,1)
      assert.equal(warnings[0].id,'invalid-@layer')
      assert.equal(warnings[0].text,'"'+name+'" cannot be used as a layer name')
      assert.equal(warnings[0].location.column,20)
    }
  }
  const outer=css('@layer initial { @layer foo { a { b: c } } }')
  assert.equal(outer.code,'@layer initial {\n  @layer foo {\n    a {\n      b: c;\n    }\n  }\n}\n')
  assert.equal(outer.warnings[0].location.column,7)
  const escaped=css('@layer outer { @layer \\69nherit; }')
  assert.equal(escaped.warnings[0].text,'"inherit" cannot be used as a layer name')
  assert.equal(escaped.warnings[0].location.length,9)
  assert.deepEqual(css('@layer inherited, defaults, initial-state;').warnings,[])
  assert.equal(css('@layer theme { @layer ui .widgets {} }').code,
    '@layer theme {\n  @layer ui .widgets {\n  }\n}\n')
  assert.equal(css('@layer theme { @layer ui. widgets; }').code,
    '@layer theme {\n  @layer ui. widgets;\n}\n')
})

test('recovering the final nested layer semicolon preserves the source warning',()=>{
  const {code,warnings}=css('@layer a { @layer b }')
  assert.equal(code,'@layer a.b;\n')
  assert.equal(warnings.length,1)
  assert.equal(warnings[0].text,'Expected ";"')
  assert.equal(warnings[0].location.column,20)
  assert.equal(css('@layer a.b { @layer c.d }',{minifyWhitespace:true}).code,'@layer a.b.c.d;\n')
  assert.equal(css('@layer a { @layer b }',{minifySyntax:false}).code,'@layer a {\n  @layer b;\n}\n')
  assert.equal(css('@layer a { @layer }').code,'@layer a {\n  @layer;\n}\n')
  assert.equal(css('@layer a { @layer b } .bad,{}').code,'@layer a {\n  @layer b;\n}\n.bad, {\n}\n')
})

test('unknown declarations use the decoded property and original token location',()=>{
  for(const input of ['a { \\2color: #f00 }','a { \\,olor: #f00 }']) {
    const {code,warnings}=css(input)
    assert.equal(code,'a {\n  \\,olor: #f00;\n}\n')
    assert.equal(warnings[0].text,'",olor" is not a known CSS property')
    assert.equal(warnings[0].location.suggestion,'color')
    assert.equal(warnings[0].location.column,4)
    assert.equal(warnings[0].notes[0].text,'Did you mean "color" instead?')
  }
  assert.deepEqual(css('a { \\63olor: red; \\2d -olor: blue }').warnings,[])
})

test('namespace at-rules warn without changing the namespace prefix or value',()=>{
  const input='@n\\61mespace ns "path";'
  const {code,warnings}=css(input)
  assert.equal(code,'@namespace ns "path";\n')
  assert.equal(warnings[0].text,'"@namespace" rules are not supported')
  assert.equal(warnings[0].id,'unsupported-@namespace')
  assert.equal(warnings[0].location.column,0)
  assert.equal(warnings[0].location.length,12)
  assert.deepEqual(css('a{content:"@namespace ns"}').warnings,[])
})

test('a missing scope parenthesis reports the misplaced block before the unbalanced opener',()=>{
  for(const [input,at] of [['@scope (a { div { color: red } }',10],['@scope to (a { div { color: red } }',13]]) {
    const {warnings}=css(input)
    assert.deepEqual(warnings.map(w=>w.text),['Unexpected "{"','Expected ")" to go with "("'])
    assert.equal(warnings[0].location.column,at)
    assert.equal(warnings[1].notes[0].text,'The unbalanced "(" is here:')
  }
  assert.deepEqual(css('@scope (.a:where(.b)) to (.c) { .x { color: red } }').warnings,[])
})

test('trailing separators in malformed family lists preserve quotes and print a gap',()=>{
  assert.equal(css("a {font-family: 'aaa bbb', }").code,'a {\n  font-family: "aaa bbb", ;\n}\n')
  assert.equal(css("a {font-family: 'aaa bbb', }",{minifyWhitespace:true}).code,'a{font-family:"aaa bbb",}\n')
  assert.equal(css("a {font-family: 'aaa bbb', !important}").code,'a {\n  font-family: "aaa bbb", !important;\n}\n')
  assert.equal(css('a{--x:1,}').code,'a {\n  --x:1,;\n}\n')
})
