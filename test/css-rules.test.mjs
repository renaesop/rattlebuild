import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const css=(source,compact=false)=>transformSync(source,{loader:'css',minifySyntax:true,minifyWhitespace:compact}).code
const conservative=source=>transformSync(source,{loader:'css',preserveCSSSemantics:true,minify:true}).code

test('nested selectors retain necessary ampersands and account for implicit descendants',()=>{
  assert.equal(css('.panel{& .item,& a{color:red}& + .next{color:blue}}'),
    '.panel {\n  .item,\n  a {\n    color: red;\n  }\n  + .next {\n    color: #00f;\n  }\n}\n')
  assert.equal(css('a{& div, & .child{left:1px}&.on{top:2px}& .row:is(&){color:red}}',true),
    'a{.child,div{left:1px}&.on{top:2px}& .row:is(&){color:red}}\n')
  assert.equal(css('a{& b{color:red}&&{left:1px}}',true),'a{& b{color:red}&&{left:1px}}\n')
  assert.equal(css('@scope (.host){& .x{color:red}}',true),'@scope(.host){& .x{color:red}}\n')
})

test('nested declarations respect selector specificity, pseudo-elements and source order',()=>{
  assert.equal(conservative('.a{color:red;&{color:blue}color:green}'),'.a{color:red;color:#00f;color:green}\n')
  assert.equal(conservative('.a,#b{&{color:red}}'),'.a,#b{&{color:red}}\n')
  assert.equal(css('a::before{&{color:red}}',true),'a:before{&{color:red}}\n')
  assert.equal(conservative('.a{&{&{width:1px}}@media screen{&{height:2px}}}'),
    '.a{width:1px;@media screen{height:2px}}\n')
})

test('only adjacent rules with compatible selectors and identical declarations merge',()=>{
  assert.equal(css('a,a{color:red;color:red}div{}b{color:red}'), 'a,\nb {\n  color: red;\n}\n')
  assert.equal(css('a { color: red; color: red } b { color: red }',true),'a,b{color:red}\n')
  assert.equal(css('a { b, :future :is() { color: red } }',true),'a{b,:future :is(){color:red}}\n')
  assert.equal(css('a{color:red}a:hover{color:red}b:future{color:red}',true),'a,a:hover{color:red}b:future{color:red}\n')
  assert.equal(css('a{color:red}b{color:green}a{color:red}',true),'a{color:red}b{color:green}a{color:red}\n')
  assert.equal(css('.a{display:-webkit-box;display:flex}.b{display:flex}',true),'.a{display:-webkit-box;display:flex}.b{display:flex}\n')
  assert.equal(css('a{--x:{a:b};color:var(--x)}b{--x:{a:b};color:var(--x)}',true),
    'a{--x:{a:b};color:var(--x)}b{--x:{a:b};color:var(--x)}\n')
})

test('layer registration, empty anonymous layers and keyframe names survive pruning',()=>{
  assert.equal(css('@layer base{.empty{}}@layer ui{@layer parts{a{color:red}}}@layer{}'),
    '@layer base;\n@layer ui.parts {\n  a {\n    color: red;\n  }\n}\n@layer {\n}\n')
  assert.equal(css('@layer a;@layer b;@layer a;@media print{.empty{}}@keyframes x{from{}to{}}',true),
    '@layer a;@layer b;@layer a;@keyframes x{}\n')
  assert.equal(css('.card{color:red;:where(){opacity:0}}',true),'.card{color:red}\n')
  assert.equal(css('a:is(){/*! preserve */color:red}',true),'a:is(){/*! preserve */color:red}\n')
  assert.equal(css('a:is(){@layer theme{color:red}}@layer base;',true),'a:is(){@layer theme{color:red}}@layer base;\n')
})

test('adjacent physical box overrides preserve both axes and important boundaries',()=>{
  assert.equal(css('a{margin:1px auto 3px 4px;margin-left:auto;inset:auto;left:1px;padding:1em;padding-right:2px}',true),
    'a{margin:1px auto 3px;inset:auto auto auto 1px;padding:1em 2px 1em 1em}\n')
  assert.equal(css('a{border-radius:1px 2px 3px 4px;border-top-right-radius:5px 6px}'),
    'a {\n  border-radius: 1px 5px 3px 4px / 1px 6px 3px 4px;\n}\n')
  assert.equal(css('a{border-top-left-radius:3px;border-radius:1px;margin:auto!important;margin-top:2px!important}',true),
    'a{border-radius:1px;margin:2px auto auto!important}\n')
  for(const input of [
    'a{padding:10px;padding-left:-1px}', 'a{padding:1px;padding-left:auto}',
    'a{margin:0;margin-left:var(--m)}', 'a{margin:0!important;margin-left:auto}',
    'a{margin:0;margin-inline:3px;margin-left:1px}', 'a{border-radius:0;border-top-left-radius:2rem}',
    'a{border-radius:1rem;border-radius:1vw}', 'a{border-radius:0;border-top-left-radius:inherit}',
    'a{left:0;inset:auto}', 'a{--m: 1px;--m: 2px}',
  ])assert.equal(conservative(input),input+'\n')
})

test('literal color channels compress without rounding fractional alpha or wide gamut colors',()=>{
  assert.equal(css('a{color:hsl(0,100%,50%);background:hsl(200grad 100% 50%);border-color:hwb(90deg 20% 40%)}',true),
    'a{color:red;background:#0ff;border-color:#693}\n')
  assert.equal(css('a{color:rgb(0 100% 0);box-shadow:rgb(255,0,17) 0 0 1px inset;fill:rgba(1,2,3,0.2)}',true),
    'a{color:#0f0;box-shadow:#f01 0 0 1px inset;fill:#01020333}\n')
  assert.equal(css('a{color:color(display-p3 0.5 0.0 0.0% / 0.5)}'),
    'a {\n  color: color(display-p3 .5 0 0% / .5);\n}\n')
  for(const input of [
    'a{color:rgba(1,2,3,0.5)}','a{color:rgb(1 2 3 / 50%)}','a{color:rgb(50%,0,0)}',
    'a{color:hsl(var(--h) 100% 50%)}','a{color:rgb(from red r g b)}','a{color:hsl(30 100% 50%)}',
    'a{color:rgb(255,0,0)blue}','a{--brand:rgb(255,0,0)}','a{color:var(--brand,rgb(255,0,0))}',
  ])assert.equal(conservative(input),input+'\n')
})

test('matrix rows count top-level arguments only and preserve the transform order',()=>{
  assert.equal(css('a { transform: matrix(1, 0, 0, 1, 1, 2) }'),
    'a {\n  transform:\n    matrix(\n      1, 0,\n      0, 1,\n      1, 2);\n}\n')
  assert.equal(css('a{transform:matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,2,3,4,1)}'),
    'a {\n  transform:\n    matrix3d(\n      1, 0, 0, 0,\n      0, 1, 0, 0,\n      0, 0, 1, 0,\n      2, 3, 4, 1);\n}\n')
  assert.equal(css('a{transform:matrix(var(--n,1),0,0,1,1,2)!important}'),
    'a {\n  transform:\n    matrix(\n      var(--n,1), 0,\n      0, 1,\n      1, 2) !important;\n}\n')
})

test('media conditions simplify equivalent operators without mixing and/or precedence',()=>{
  assert.equal(css('@media screen and (((a) and (b)) and (c)){a{color:red}}'),
    '@media screen and (a) and (b) and (c) {\n  a {\n    color: red;\n  }\n}\n')
  assert.equal(css('@media screen and ((a) or (b)){a{color:red}}'),
    '@media screen and ((a) or (b)) {\n  a {\n    color: red;\n  }\n}\n')
  assert.equal(css('@media not ((not (a)) and (not (b))){a{color:red}}'),
    '@media (a) or (b) {\n  a {\n    color: red;\n  }\n}\n')
  assert.equal(css('@media not (width <= 20em){a{color:red}}'),
    '@media (width > 20em) {\n  a {\n    color: red;\n  }\n}\n')
  assert.equal(css('@media not (1px < width < 3px){a{color:red}}'),
    '@media not (1px < width < 3px) {\n  a {\n    color: red;\n  }\n}\n')
})

test('repeated media guards remove only redundant checks and retain conditional layers',()=>{
  assert.equal(css('@media print{@media not screen{@media print{a{color:red}}}}',true),
    '@media print{@media not screen{a{color:red}}}\n')
  assert.equal(css('a{@media (color){b{color:red}}@media (color){b{color:red}}}',true),
    'a{@media(color){b{color:red}}}\n')
  assert.equal(css('@media print{@layer{a{color:red}}}@media print{@layer{a{color:red}}}',true),
    '@media print{@layer{a{color:red}}}@media print{@layer{a{color:red}}}\n')
  assert.throws(()=>css('@media (color] { a {} }'),SyntaxError)
  const bad=transformSync('.a,{}b{color:red}',{loader:'css',minify:true})
  assert.equal(bad.code,'.a,{}b{color:red}\n')
  assert.equal(bad.warnings[0].location.column,3)
})
