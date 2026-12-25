import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code
const legacy=source=>transformSync(source,{loader:'css',minifyWhitespace:true,
  supported:{'modern-rgb-hsl':false,hwb:false,'color-functions':false}}).code

test('CSS numeric exponents work in exact RGB, HSL, HWB and Lab channels',()=>{
  assert.equal(min('a{color:rgb(2.55E+2 0 0/2E-1);background:hsl(1.2e+2deg 1e2% 5e1%)}'),
    'a{color:#f003;background:#0f0}\n')
  assert.equal(min('a{color:hwb(-2.7E2deg 2e1% 4e1%/2e-1)}'),'a{color:#6933}\n')
  assert.equal(legacy('a{color:lab(5E+1% 0 0 / 2.5e1%);background:color(srgb 1e0 0 0/.5)}'),
    'a{color:rgba(119,119,119,.25);background:rgba(255,0,0,.5)}\n')
})

test('legacy mixed RGB and hue unit conversion preserve exact decimals',()=>{
  assert.equal(legacy('a{color:rgb(0.000001% 255 0/50%);background:rgb(1.23456789% 0 255 / 5e-1)}'),
    'a{color:rgba(0.00000255,255,0,0.5);background:rgba(3.1481481195,0,255,0.5)}\n')
  assert.equal(legacy('a{color:hsl(0.123456789deg 50% 50% / 25%);background:hsl(0.000001turn 50% 50% / 0.01%)}'),
    'a{color:hsla(.123456789,50%,50%,0.25);background:hsla(.00036,50%,50%,0.0001)}\n')
  assert.equal(legacy('a{color:hsl(-.05006grad 50% 50%)}'),'a{color:hsl(-.045054,50%,50%)}\n')
})

test('literal alpha and RGB byte conversion never tolerates authored rounding errors',()=>{
  for(const source of [
    'a{color:rgba(0 0 0/0.000000000000001)}',
    'a{color:hsl(0 100% 50%/99.99999999999999%)}',
    'a{color:rgb(254.99999999999999 0 0)}',
    'a{color:rgb(0.000000000000001% 0% 0%)}',
  ]) assert.equal(min(source,{preserveCSSSemantics:true}),source+'\n')
})

test('bounded numeric exponents distinguish dimensions and malformed tokens',()=>{
  assert.equal(min('a{transition:opacity 5e-3s;animation-delay:1E-3s}'),
    'a{transition:opacity 5ms;animation-delay:1ms}\n')
  assert.equal(min('a{width:1e+2px;opacity:2E-1;height:1.0e2px}'),
    'a{width:100px;opacity:.2;height:100px}\n')
  assert.equal(min('a{height:-0e4px;opacity:-5e-1}'),'a{height:-0px;opacity:-.5}\n')
  for(const source of [
    'a{color:rgb(1e/**/2 0 0);background:rgb(1/**/e2 0 0)}',
    'a{color:rgb(0 0 0/);background:color(srgb 1 2 3/)}',
    'a{width:0.;height:0.%;animation:b 1.s}',
    'a{color:color(srgb 1e-25 0 0);animation:b 1E3ms}',
    'a{--size:1e2px;width:1em;height:1ex;z-index:1e0}',
    'a{width:1e-;color:rgb(0 0 0/1e-500);animation-delay:1e20s}',
    'a{color:rgb(1e 2 0);background:rgb(var(--red) 0 0)}',
  ]) assert.equal(min(source,{preserveCSSSemantics:true}),source+'\n')
})
