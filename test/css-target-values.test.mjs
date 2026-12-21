import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function legacy(css, options={}) {
  return transformSync(css,{loader:'css',minifyWhitespace:true,supported:{
    'rebecca-purple':false,'hwb':false,'inset-property':false,
    'modern-rgb-hsl':false,'hex-rgba':false,'color-functions':false,
  },...options}).code
}

test('inset expands only when all four resulting sides are known and valid',()=>{
  assert.equal(legacy('a{left:auto;inset:1px 2% auto!important;top:4px}'),
    'a{left:auto;top:1px!important;right:2%!important;bottom:auto!important;left:2%!important;top:4px}\n')
  assert.equal(legacy('a{inset:-2em auto 1px 0}'),'a{top:-2em;right:auto;bottom:1px;left:0}\n')
  assert.equal(legacy('a{inset:inherit}'),'a{top:inherit;right:inherit;bottom:inherit;left:inherit}\n')
  assert.equal(legacy('a{inset:0px}',{minifySyntax:true}),'a{top:0;right:0;bottom:0;left:0}\n')
  const invalid='a{--inset:1px;inset:var(--box);inset:0 invalid;inset:1px 2px 3px 4px 5px}'
  assert.equal(legacy(invalid),invalid+'\n')
})

test('color identifiers lower within shorthands and gradients but not unrelated names',()=>{
  const css='.rebeccapurple{--paint:rebeccapurple;animation:rebeccapurple 1s;border:solid Rebeccapurple;background:linear-gradient(rebeccapurple,#123)}'
  assert.equal(legacy(css),'.rebeccapurple{--paint:rebeccapurple;animation:rebeccapurple 1s;border:solid #663399;background:linear-gradient(#663399,#123)}\n')
  assert.equal(legacy('a{color:rebeccapurple;background:#1234}',{supported:{'rebecca-purple':false}}),
    'a{color:#663399;background:#1234}\n')
  const opaque='a{--some-color:#abcd;unknown-color:rebeccapurple;fill:url(#abcd);color:var(--x,rebeccapurple)}'
  assert.equal(legacy(opaque),opaque+'\n')
})

test('convert literal modern RGB and HSL channels without splitting a substitution',()=>{
  assert.equal(legacy('a{color:rgb(1 2 3 / 25%);background:hsla(.5turn 40% 30%);border:1px solid hsl(1deg 20% 30%/0.4)}'),
    'a{color:rgba(1,2,3,0.25);background:hsl(180,40%,30%);border:1px solid hsla(1,20%,30%,0.4)}\n')
  assert.equal(legacy('a{color:rgb(100% 0 0);background:rgb(1%,2%,3%,0.4%)}'),
    'a{color:rgb(255,0,0);background:rgba(1%,2%,3%,0.004)}\n')
  const dynamic='a{color:hsl(var(--channels));color:rgb(1 2 var(--b));color:rgb(none 0 0)}'
  assert.equal(legacy(dynamic),dynamic+'\n')
})

test('HWB hues wrap, neutral channels normalize, and missing components stay intact',()=>{
  assert.equal(legacy('a{color:hwb(450deg 20% 40%);background:hwb(1 40% 80%);border-color:hwb(.75turn 20% 40% / 75%)}'),
    'a{color:#669933;background:#555555;border-color:rgba(102,51,153,.75)}\n')
  assert.equal(legacy('a{color:color(srgb 1 0 50% / 0.5)}'),'a{color:rgba(255,0,128,.5)}\n')
  const invalid='a{color:hwb(1deg,20%,40%);color:hwb(none 20% 40%);color:hwb(1deg var(--x) 40%)}'
  assert.equal(legacy(invalid),invalid+'\n')
})

test('media ranges preserve inclusive and strict boundaries, including import conditions',()=>{
  const options={loader:'css',supported:{'media-range':false}}
  const print=css=>transformSync(css,options).code
  assert.equal(print('@import "a.css" (10em<=width<=20em);'),
    '@import "a.css" (min-width: 10em) and (max-width: 20em);\n')
  assert.equal(print('@media (100px<height<=200px){a{color:red}}'),
    '@media (not (max-height: 100px)) and (max-height: 200px) {\n  a {\n    color: red;\n  }\n}\n')
  assert.equal(print('@media screen and (width > 5.5em){a{display:grid}}'),
    '@media screen and (not (max-width: 5.5em)) {\n  a {\n    display: grid;\n  }\n}\n')
  assert.equal(print('@media (width > 1px){a{--range:(1px < width)}}'),
    '@media not (max-width: 1px) {\n  a {\n    --range:(1px < width);\n  }\n}\n')
})
