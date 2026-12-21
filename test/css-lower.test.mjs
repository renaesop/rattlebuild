import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function lower(source,useIs=true) {
  return transformSync(source,{loader:'css',minifyWhitespace:true,
    supported:{nesting:false,'is-pseudo-class':useIs}})
}

test('implicit descendants, leading combinators and compound nesting preserve their relationships',()=>{
  assert.equal(lower('.nav{.item{color:red}&.open{color:green}>a{&:hover{color:blue}}}').code,
    '.nav .item{color:red}.nav.open{color:green}.nav>a:hover{color:blue}\n')
  assert.equal(lower('.shell .icon{.selected &{opacity:1}& .next &{opacity:0}}').code,
    '.selected :is(.shell .icon){opacity:1}.shell .icon .next :is(.shell .icon){opacity:0}\n')
  assert.equal(lower('&.root{color:red}').code,':scope.root{color:red}\n')
})

test('each nesting selector can select any parent, even in the same complex selector',()=>{
  const input='.a,.b{&>&{display:flex}}'
  assert.equal(lower(input).code,':is(.a,.b)>:is(.a,.b){display:flex}\n')
  assert.equal(lower(input,false).code,'.a>.a,.a>.b,.b>.a,.b>.b{display:flex}\n')
  assert.equal(lower('.a,.b{.c,.d{color:red}}',false).code,
    '.a .c,.a .d,.b .c,.b .d{color:red}\n')
  assert.equal(lower('#root,.root{&:hover{width:1px}}').code,':is(#root,.root):hover{width:1px}\n')
})

test('selector pseudo-classes recurse without rewriting attribute contents or declaration values',()=>{
  assert.equal(lower('.card{:where(.label&,span:is(.bar &)){content:"&"}:has(>&){display:flex}}').code,
    ':where(.card.label,span:is(.bar .card)){content:"&"}:has(>.card){display:flex}\n')
  assert.equal(lower('.card{[data-tag="&"]{--data:{a:&};background:url(a&b.svg)}}').code,
    '.card [data-tag="&"]{--data:{a:&};background:url(a&b.svg)}\n')
  const negation=lower('.card,.panel{:not(&){opacity:0}}',false)
  assert.equal(negation.code,':not(:is(.card,.panel)){opacity:0}\n')
  assert.deepEqual(negation.warnings.map(w=>w.id),['unsupported-css-nesting'])
})

test('nested declarations keep their position relative to competing declarations and group rules',()=>{
  assert.equal(lower('.a{color:red;&{color:blue}color:green}').code,
    '.a{color:red}.a{color:blue}.a{color:green}\n')
  assert.equal(lower('.a{color:red;& :where(.b){color:blue}color:green}').code,
    '.a{color:red}.a :where(.b){color:blue}.a{color:green}\n')
  assert.equal(lower('.a{color:red;& .b{color:blue}color:green}').code,
    '.a{color:red;color:green}.a .b{color:blue}\n')
  assert.equal(lower('.a{@media screen{color:red;&.hot{color:blue}}@layer ui{display:flex}color:green}').code,
    '@media screen{.a{color:red}.a.hot{color:blue}}@layer ui{.a{display:flex}}.a{color:green}\n')
  assert.equal(lower('a{@layer base{}@media print{}}').code,'@layer base;\n')
})

test('a parent pseudo-element can own declarations but cannot substitute for an ampersand',()=>{
  assert.equal(lower('a,b::before{color:red;&:hover{color:green}@supports (display:grid){display:grid}}').code,
    'a,b::before{color:red}a:hover{color:green}@supports (display:grid){a,b::before{display:grid}}\n')
  assert.equal(lower('::placeholder{body &{color:red}}').code,'body :is(){color:red}\n')
})

test('an unavoidable :is() is reported at the original ampersand on older targets',()=>{
  const result=lower('a{>b&{color:red}}',false)
  assert.equal(result.code,'a>a:is(b){color:red}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column,w.location.length]),
    [['unsupported-css-nesting',4,1]])
  assert.equal(lower('a{>b&{color:red}}').warnings.length,0)
})

test('nested selector expansion has a bound with or without :is()',()=>{
  const css='a,b{'.repeat(20)+'color:red'+'}'.repeat(20)
  for(const target of ['safari1','safari14']) {
    assert.throws(()=>transformSync(css,{loader:'css',target}),/CSS nesting is causing too much expansion/)
  }
  // Leave room for selectors under the public API's 256 KiB input cap.
  const value='x'.repeat(128*1024)
  assert.equal(lower('.a{.b{--payload:"'+value+'"}}').code,'.a .b{--payload:"'+value+'"}\n')
})

test('Sass suffixes are left alone with a diagnostic instead of becoming type selectors',()=>{
  const result=lower('.card{&--header{color:red}}')
  assert.equal(result.code,'.card{&--header{color:red}}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.text]),[
    ['css-syntax-error','Cannot use type selector "--header" directly after nesting selector "&"'],
  ])
})

test('alpha colors lower only where a color is expected and survive syntax minification',()=>{
  const legacy={loader:'css',supported:{'hex-rgba':false}}
  assert.equal(transformSync('a{color:#1234;outline-color:#11223380;background:#123f}',legacy).code,
    'a {\n  color: rgba(17, 34, 51, .267);\n  outline-color: rgba(17, 34, 51, .5);\n  background: #112233;\n}\n')
  assert.equal(transformSync('a{color:#abcd;border-color:#f003}',{...legacy,minify:true}).code,
    'a{color:rgba(170,187,204,.867);border-color:rgba(255,0,0,.2)}\n')
  assert.equal(transformSync('a{border:solid#1234}',{...legacy,minifyWhitespace:true}).code,
    'a{border:solid rgba(17,34,51,.267)}\n')
  const input='#abcd{--brand:#abcd;content:"#abcd";background:url(#abcd),linear-gradient(#1230,#12345678)}'
  assert.equal(transformSync(input,{...legacy,minifyWhitespace:true}).code,
    '#abcd{--brand:#abcd;content:"#abcd";background:url(#abcd),linear-gradient(rgba(17,34,51,0),rgba(18,52,86,.47))}\n')
})
