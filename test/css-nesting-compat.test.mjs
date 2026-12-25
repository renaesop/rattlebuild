import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const css=(source,opts={})=>transformSync(source,{loader:'css',...opts})
const min=(source,options)=>css(source,{minify:true,...options}).code

test('an invalid type suffix keeps the whole qualified-rule prelude in recovery mode',()=>{
  const result=css('.box{.link,&__label{color:green}}')
  assert.equal(result.code,'.box {\n  .link, &__label {\n    color: green;\n  }\n}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.text,w.location.column,w.location.length,w.location.suggestion]),[
    ['css-syntax-error','Cannot use type selector "__label" directly after nesting selector "&"',11,8,'__label&'],
  ])
  assert.equal(css('a{.link:is(.x,.y), &bad{color:blue}}').code,
    'a {\n  .link:is(.x, .y), &bad {\n    color: blue;\n  }\n}\n')
  assert.equal(css('a{.link,& label{color:red}}').code,
    'a {\n  .link,\n  & label {\n    color: red;\n  }\n}\n')
})

test('equal-specificity parent selectors can absorb a declaration-only nesting rule',()=>{
  assert.equal(min('a,b{&{display:block}}'),'a,b{display:block}\n')
  assert.equal(min('.a,.b{color:red;&{color:blue}color:green}',{preserveCSSSemantics:true}),'.a,.b{color:red;color:#00f;color:green}\n')
  assert.equal(min('.a:hover,.b:focus{@media print{&{color:red}}}'),'.a:hover,.b:focus{@media print{color:red}}\n')
  assert.equal(min('a.x,span[data-id]{&{width:2px}}'),'a.x,span[data-id]{width:2px}\n')
  assert.equal(min('#left,#right{&{opacity:.5}}'),'#left,#right{opacity:.5}\n')
  assert.equal(min('a{.x,.y{&{color:red}}}'),'a{.x,.y{color:red}}\n')
})

test('scope, pseudo-elements and differing specificity keep explicit nesting',()=>{
  for(const source of [
    '& .active{color:red}',
    'a,span:hover{&{color:red}}',
    '#left,.right{&{color:red}}',
    '*,a{&{color:red}}',
    'a,.b{@media print{&{opacity:1}}}',
    'a:before,b:after{&{color:red}}',
    '.a,.b{&:hover{opacity:1}}',
    '.a,.b{&&{opacity:1}}',
  ]) assert.equal(min(source,{preserveCSSSemantics:true}),source+'\n')
})
