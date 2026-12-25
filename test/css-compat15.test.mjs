import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const css=(source,compact=true)=>transformSync(source,{loader:'css',preserveCSSSemantics:true,minifySyntax:true,minifyWhitespace:compact}).code

test('independent declarations keep the parent before an inlined nesting rule',()=>{
  assert.equal(css('.panel{&{opacity:.4;color:green}display:block;visibility:visible}'),
    '.panel{display:block;visibility:visible;opacity:.4;color:green}\n')
  assert.equal(css('article{&,&{color:red}zoom:1.2}',false),
    'article {\n  zoom: 1.2;\n  color: red;\n}\n')
  assert.equal(css('a{@media screen{&{color:red}opacity:.2}}'),
    'a{@media screen{opacity:.2;color:red}}\n')
})

test('inlining preserves declaration conflicts, logical mapping, shorthands and fallbacks',()=>{
  for(const [input,expected] of [
    ['a{&{color:red}COLOR:green}', 'a{color:red;COLOR:green}'],
    ['a{&{opacity:.3}opacity:.6}', 'a{opacity:.3;opacity:.6}'],
    ['a{&{width:10px}inline-size:20px}', 'a{width:10px;inline-size:20px}'],
    ['a{&{background-color:red}background:green}', 'a{background-color:red;background:green}'],
    ['a{&{color:red}all:unset}', 'a{color:red;all:unset}'],
    ['a{&{color:red}--custom:green}', 'a{color:red;--custom:green}'],
    ['a{&{display:block}display:flex}', 'a{display:block;display:flex}'],
    ['a{&{color:red}&:hover{color:green}display:flex}', 'a{color:red;&:hover{color:green}display:flex}'],
    ['a{&{color:red}opacity:.5;color:green}', 'a{opacity:.5;color:red;color:green}'],
    ['a,#b{&{color:red}opacity:.5}', 'a,#b{&{color:red}opacity:.5}'],
  ]) assert.equal(css(input),expected+'\n')
})

test('adjacent nesting blocks preserve their own order across empty rules and semicolons',()=>{
  assert.equal(css('.card{&{opacity:.7};&{};; &{color:red} ; display:grid}'),
    '.card{display:grid;opacity:.7;color:red}\n')
  assert.equal(css('a{&{color:red}&{color:green}width:2px}'),
    'a{width:2px;color:red;color:green}\n')
  assert.equal(css('a{&{opacity:.4}&{};;}'),'a{opacity:.4}\n')
  assert.equal(css('a{&{width:20px}height:2px;&{opacity:.6}width:12px}'),
    'a{height:2px;width:20px;opacity:.6;width:12px}\n')
})

test('priority and unsupported declarations never hide an ordering conflict',()=>{
  assert.equal(css('a{&{opacity:.4!important}color:red!important;opacity:.6}'),
    'a{color:red!important;opacity:.4!important;opacity:.6}\n')
  assert.equal(css('a{&{opacity:.4}opacity:.6!important;display:block}'),
    'a{opacity:.4;opacity:.6!important;display:block}\n')
  assert.equal(css('a{&{color:red}all:unset!important;opacity:.5}'),
    'a{color:red;all:unset!important;opacity:.5}\n')
  assert.equal(css('a{&{opacity:.4}future:value;display:block}'),
    'a{opacity:.4;future:value;display:block}\n')
  assert.equal(css('a{&{opacity:.4}&{future:value}display:block}'),
    'a{opacity:.4;future:value;display:block}\n')
  assert.equal(css('a{&{color:red}/*! keep */opacity:.5}'),
    'a{color:red;/*! keep */opacity:.5}\n')
})
