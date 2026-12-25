import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=source=>transformSync(source,{loader:'css',minifyWhitespace:true,supported:{nesting:false}})
const min=source=>transformSync(source,{loader:'css',minify:true}).code

test('scope roots inherit the nesting selector but limits and contents use the zero-specificity scope root',()=>{
  assert.equal(lower('.parent{@scope (& > .scope) to (& .limit){& .content{color:red}}}').code,
    '@scope(.parent>.scope)to (:where(:scope) .limit){:where(:scope) .content{color:red}}\n')
  assert.equal(lower('.card{@scope (&) to (>header > *){:scope > header{border:0}}}').code,
    '@scope(.card)to (>header>*){:scope>header{border:0}}\n')
  assert.equal(lower('@scope (.panel) to (& .limit){&{color:red}.child{color:blue}}').code,
    '@scope(.panel)to (:where(:scope) .limit){:where(:scope){color:red}.child{color:blue}}\n')
})

test('scope limits, repeated scopes and intervening groups keep independent selector environments',()=>{
  assert.equal(lower('.card,.item{@scope (&.selected){:scope{display:block}}}').code,
    '@scope(:is(.card,.item).selected){:scope{display:block}}\n')
  assert.equal(lower('.box{@scope (&){@scope (& .inner){&{display:block}}}}').code,
    '@scope(.box){@scope(:where(:scope) .inner){:where(:scope){display:block}}}\n')
  assert.equal(lower('.list{@media print{@scope (&){@supports (display:grid){&>.row{display:grid}}}}}').code,
    '@media print{@scope(.list){@supports (display:grid){:where(:scope)>.row{display:grid}}}}\n')
  assert.equal(lower('.card{@scope (.panel){.item{&:hover{color:green}}}}').code,
    '@scope(.card .panel){.item:hover{color:green}}\n')
})

test('declarations inside a scope retain zero specificity and order across nested style rules',()=>{
  assert.equal(lower('.item{@scope (&){color:red;.row{display:flex}color:green}color:blue}').code,
    '@scope(.item){:where(:scope){color:red}.row{display:flex}:where(:scope){color:green}}.item{color:blue}\n')
  assert.equal(lower('@scope (.card){@media print{color:red;.x{color:green}}}').code,
    '@scope(.card){@media print{:where(:scope){color:red}.x{color:green}}}\n')
  assert.equal(lower('.pane{@scope (&){:scope{--content:"&";background:url(x&y)}}}').code,
    '@scope(.pane){:scope{--content:"&";background:url(x&y)}}\n')
})

test('malformed scope preludes preserve the authored selector and diagnostic',()=>{
  const input='.box{@scope (&) to bad{.item{color:red}}}'
  const result=lower(input)
  assert.equal(result.code,'.box{@scope(&)to bad{.item{color:red}}}\n')
  assert.deepEqual(result.warnings.map(w=>[w.text,w.location.column]),[['Expected "(" but found "bad"',19]])
})

test('legacy pseudo-elements are excluded from & even with escapes and mixed case',()=>{
  assert.equal(min('.box:BEFORE{&{color:red}}'),'.box:BEFORE{&{color:red}}\n')
  assert.equal(min('.box:b\\65 fore{&{color:red}}'),'.box:before{&{color:red}}\n')
  assert.equal(min('.box:FirSt-LiNe{@media print{&{color:red}}}'),
    '.box:FirSt-LiNe{@media print{&{color:red}}}\n')
  assert.equal(min('.box:hover{&{color:red}}'),'.box:hover{color:red}\n')
})

const old=source=>transformSync(source,{loader:'css',preserveCSSSemantics:true,minifyWhitespace:true,
  supported:{nesting:false,'is-pseudo-class':false}})

test('unequal parent specificity keeps :is on old targets and warns at the substituted selector',()=>{
  const result=old('#hero,.card{&>.item{color:red}}')
  assert.equal(result.code,':is(#hero,.card)>.item{color:red}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column,w.location.length]),
    [['unsupported-css-nesting',12,1]])
  assert.equal(old('.btn,#go{&+&{display:flex}}').code,
    ':is(.btn,#go)+:is(.btn,#go){display:flex}\n')
  assert.equal(old('.a{&&,&{& .x{color:red}}}').code,
    ':is(.a.a,.a) .x{color:red}\n')
  assert.equal(old('.a.a,.b{.icon{color:red}}').code,
    ':is(.a.a,.b) .icon{color:red}\n')
})

test('functional pseudo-classes contribute the specificity of their most specific arguments',()=>{
  for(const [src,expected] of [
    [':where(.x),.y{.z{color:red}}',':is(:where(.x),.y) .z{color:red}'],
    ['.item:not(.x),div.y{&.mark{color:red}}',':is(.item:not(.x),div.y).mark{color:red}'],
    ['a:has(>.bar,#hero),a.bar{&:hover{color:red}}',':is(a:has(>.bar,#hero),a.bar):hover{color:red}'],
    [':nth-child(2n of #top,.tag),.item{.sub{color:red}}',':is(:nth-child(2n of#top,.tag),.item) .sub{color:red}'],
    ['.a,#b{:not(&){color:red}}',':not(:is(.a,#b)){color:red}'],
  ]){
    const result=old(src)
    assert.equal(result.code,expected+'\n')
    assert.deepEqual(result.warnings.map(w=>w.id),['unsupported-css-nesting'])
  }
})

test('equal weights and non-nested declarations remain representable without :is',()=>{
  for(const [src,expected] of [
    ['.a,.b{&&{color:red}}','.a.a,.a.b,.b.a,.b.b{color:red}'],
    ['.a:hover,.b.b{&.c{color:red}}','.a:hover.c,.b.b.c{color:red}'],
    ['.a,a:where(.x){color:red}', '.a,a:where(.x){color:red}'],
    ['#hero,.card{color:red;@media print{display:block}}','#hero,.card{color:red}@media print{#hero,.card{display:block}}'],
    ['.btn:where(#go),.card{>p{display:block}}','.btn:where(#go)>p,.card>p{display:block}'],
  ]){
    const result=old(src)
    assert.equal(result.code,expected+'\n')
    assert.deepEqual(result.warnings,[])
  }
})

test('scope syntax protects explicit anchors, at-rule statements and token boundaries',()=>{
  assert.equal(min('.pane{@scope (&){& .item:has(:scope){color:red}}}'),
    '.pane{@scope(&){& .item:has(:scope){color:red}}}\n')
  assert.equal(lower('.a{@scope (&){@layer base;color:red;@layer theme;display:grid}}').code,
    '@scope(.a){@layer base;:where(:scope){color:red}@layer theme;:where(:scope){display:grid}}\n')
  assert.equal(lower('.x{@scope (&) to(.stop){&>.row{color:red}}}').code,
    '.x{@scope(&)to(.stop){&>.row{color:red}}}\n')
  assert.equal(lower('.x{@scope (&){--payload:{key:&};.label{content:"&"}}}').code,
    '@scope(.x){:where(:scope){--payload:{key:&}}.label{content:"&"}}\n')
})

test('scoped relative parents keep child combinators and permit ancestors outside the scope',()=>{
  assert.equal(lower('@scope (.outer){>.item,>.x{&>.child{z-index:42}}}').code,
    '@scope(.outer){:is(:where(:scope)>.item,:where(:scope)>.x)>.child{z-index:42}}\n')
  assert.equal(lower('@scope (.outer){.item{.outside &{z-index:42}}}').code,
    '@scope(.outer){.outside :is(:where(:scope) .item){z-index:42}}\n')
  assert.equal(lower('@scope (.outer){>.item{.outside &{z-index:42}}}').code,
    '@scope(.outer){.outside :is(:where(:scope)>.item){z-index:42}}\n')
  assert.equal(lower('@scope (.outer){.panel{@scope (&.inner){:scope{z-index:42}}}}').code,
    '@scope(.outer){@scope(.panel.inner){:scope{z-index:42}}}\n')
})

test('invalid selectors after pseudo-elements stay invalid while compound prefixes are substituted',()=>{
  for(const input of ['.outer{::before&{color:red}}','.outer{.box:after&{color:red}}',
    '.outer{&::before&{color:red}}','.outer{::part(label)&{color:red}}']){
    assert.equal(lower(input).code,input+'\n')
  }
  assert.equal(lower('.outer{.box&::before{color:red}}').code,'.outer.box::before{color:red}\n')
})
