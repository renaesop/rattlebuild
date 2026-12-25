import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code

test('equal-weight selector lists can inline a plain nesting rule without merging unrelated selectors',()=>{
  for(const [source,expected] of [
    ['.tile:is(.hot,.cold),.tile.selected{&{z-index:2}}','.tile:is(.hot,.cold),.tile.selected{z-index:2}'],
    ['.tag:where(#one),.label{&{color:red}}','.tag:where(#one),.label{color:red}'],
    ['.btn:not(.ok),.btn:focus{&{color:red}}','.btn:not(.ok),.btn:focus{color:red}'],
    ['.a .b,.c>.d{@media print{&{opacity:.5}}}', '.a .b,.c>.d{@media print{opacity:.5}}'],
    ['.a:has(>.b),.c.d{@layer ui{&{color:red}}}', '.a:has(>.b),.c.d{@layer ui{color:red}}'],
    ['.a:nth-child(2n of .item),.c.d.e{&{color:red}}','.a:nth-child(2n of.item),.c.d.e{color:red}'],
    ['custom-element,article{&{display:grid}}','custom-element,article{display:grid}'],
  ]) assert.equal(min(source),expected+'\n')
})

test('unknown forgiving-list branches, unequal weights and pseudo-elements block inlining',()=>{
  for(const source of [
    'div,span:hover{&{color:red}}',
    'div,span:hover{@media print{&{color:red}}}',
    '.x:where(#id),.x.y{&{color:red}}',
    '.a:is(#id:future,.x),#b.a.c{&{color:red}}',
    '.a:is(.x,#id),.a.b{&{color:red}}',
    '.a:before,.b:after{&{color:red}}',
    '.a,.b{&&{color:red}}',
    '.outer{.target:where(&),.item{&{z-index:42}}}.target{z-index:0}',
  ]) assert.equal(min(source,{preserveCSSSemantics:true}),source+'\n')
})

test('safe adjacent rules merge across supported type and attribute selectors',()=>{
  assert.equal(min('label{display:block}select{display:block}textarea{display:block}'),
    'label,select,textarea{display:block}\n')
  assert.equal(min('p code{color:red}pre code{color:red}kbd{color:red}'),
    'p code,pre code,kbd{color:red}\n')
  assert.equal(min('input[type=text]{color:red}a[rel~=external]{color:red}'),
    'input[type=text],a[rel~=external]{color:red}\n')
  assert.equal(min('a[title^=app]{display:block}a[title$=end]{display:block}'),
    'a[title^=app],a[title$=end]{display:block}\n')
})

test('an unsupported selector must not invalidate an adjacent fallback rule',()=>{
  for(const source of [
    'a{color:red}input:focus{color:red}',
    'input:focus{color:red}a{color:red}',
    'a{color:red}video{color:red}',
    'a{color:red}a[attr=v i]{color:red}',
    'a{color:red}.item:is(.hot,.cold){color:red}',
    'a{color:red}a+span{color:red}',
    'a{color:red}a|span{color:red}',
    'a{color:red}a:future{color:red}',
  ]) assert.equal(min(source),source+'\n')
})

test('bounded exponent normalization is exact for box dimensions and transform operations',()=>{
  assert.equal(min('a{padding:1e1px 1e1px;margin:5e-1em 5e-1em;transform:translate(10e0px,0e0px)}'),
    'a{padding:10px;margin:.5em;transform:translate(10px)}\n')
  assert.equal(min('a{border-radius:1e1px 10px/2e1% 20%;transform:scale(2.00e+0,2)}'),
    'a{border-radius:10px/20%;transform:scale(2)}\n')
  assert.equal(min('a{padding-top:1E1px;padding-right:20px;padding-left:2e1px;padding-bottom:10px}'),
    'a{padding:10px 20px}\n')
  for(const source of [
    'a{padding:1em 1ex;transform:translate(1e-500px,0)}',
    'a{margin:1e20px 1e20px;z-index:1e0}',
    'a{padding:10px;padding-left:-1e1px}',
    'a{margin:1.e2px 1.e2px;--size:1e2px}',
    'a{width:0.;height:0.%;animation:b 1.s}',
  ]) assert.equal(min(source,{preserveCSSSemantics:true}),source+'\n')
})

test('escaped of keywords count filter specificity before nesting is removed',()=>{
  assert.equal(min(String.raw`.inner:nth-child(1 \6f f #b),.item.child{&{z-index:42}}.item.child{z-index:0}`,{preserveCSSSemantics:true}),
    '.inner:nth-child(1 of#b),.item.child{&{z-index:42}}.item.child{z-index:0}\n')
})
