import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function downlevel(css,feature='gradient-interpolation') {
  return transformSync(css,{loader:'css',supported:{[feature]:false},minifyWhitespace:true}).code
}

test('polar colors follow the selected hue arc and preserve the gradient kind',()=>{
  assert.equal(downlevel('a{background:linear-gradient(in hsl shorter hue,red,green)}'),
    'a{background:linear-gradient(#ff0000,#df7000,#bfbf00,#50a000,#008000)}\n')
  assert.equal(downlevel('a{mask-image:repeating-conic-gradient(in hsl longer hue,red,green)}'),
    'a{mask-image:repeating-conic-gradient(#ff0000,#ef0078,#df00df,#6800cf,#0000c0,#0058b0,#00a0a0,#009048,#008000)}\n')
})

test('premultiplied colors respect transition hints and explicit positions',()=>{
  assert.equal(downlevel('a{background:radial-gradient(yellow,25%,#11223344)}','gradient-midpoints'),
    'a{background:radial-gradient(#ffff00,#f2f303de,#eced04d0 6.25%,#e1e306bd 12.5%,#cdd00ba2 25%,#a2a8147b,#6873205d,#11223344)}\n')
  assert.equal(downlevel('a{background:linear-gradient(red 20%,50%,blue 80%)}','gradient-midpoints'),
    'a{background:linear-gradient(#ff0000 20%,#0000ff 80%)}\n')
  assert.equal(downlevel('a{background:linear-gradient(to right in lab,red 9.999%,red 10.001%)}'),
    'a{background:linear-gradient(to right,#ff0000 9.999%,#ff0000 10.001%)}\n')
  assert.equal(downlevel('a{background:conic-gradient(in hsl,red 90deg,blue 0.25turn)}'),
    'a{background:conic-gradient(#ff0000 25%,#0000ff 25%)}\n')
})

test('wide gamut stops provide a legacy fallback while respecting the author cascade',()=>{
  const source='linear-gradient(color(display-p3 1 0 0),color(display-p3 1 0 0))'
  const wide='linear-gradient(color(xyz 0.487 0.229 0),color(xyz 0.487 0.229 0))'
  assert.equal(downlevel('a{background:'+source+'!important}','color-functions'),
    'a{background:linear-gradient(#ff0e0e,#ff0e0e)!important;background:'+wide+'!important}\n')
  assert.equal(downlevel('a{background:red;background:'+source+'}','color-functions'),
    'a{background:red;background:'+wide+'}\n')
})

test('dynamic or malformed stops and unrelated names preserve the authored expression',()=>{
  for(const input of [
    'a{background:linear-gradient(in lab,red,var(--end))}',
    'a{background:linear-gradient(in hsl,red,currentColor)}',
    'a{background:linear-gradient(in hsl wrong hue,red,blue)}',
    'a{background:linear-gradient(in custom,red 30%,blue 30%)}',
    'a{background:linear-gradient(in srgb-linear,red 20px,blue 50%)}',
    'a{--gradient:linear-gradient(in hsl,red,blue);content:"linear-gradient(in lab,red,blue)"}',
  ]) assert.equal(downlevel(input),input+'\n')
})
