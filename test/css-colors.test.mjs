import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const legacy=source=>transformSync(source,{loader:'css',supported:{'color-functions':false},minifyWhitespace:true}).code

test('linear RGB and D50 Lab convert to sRGB with independent alpha',()=>{
  assert.equal(legacy('a{color:color(srgb-linear .5 .5 .5);background:lab(50% 0 0/25%)}'),
    'a{color:#bcbcbc;background:rgba(119,119,119,.25)}\n')
  assert.equal(legacy('a{color:oklab(50% 0 0);border-color:lch(100 0 45deg)}'),
    'a{color:#636363;border-color:#ffffff}\n')
  // esbuild 0.28.2 treats 100% as 125 for both Lab and LCH chroma.
  assert.equal(legacy('a{color:lch(95.38 19% 130.22);background:lch(95.38 28.5 130.22)}'),
    'a{color:#deface;background:#dafcc6}\n')
})

test('out-of-gamut colors get an adjacent fallback and keep the original declaration',()=>{
  assert.equal(legacy('a{background:color(display-p3 1 0 0)!important;color:oklch(.65 .3 50)}'),
    'a{background:#ff0f0e!important;background:color(display-p3 1 0 0)!important;color:#e56300;color:oklch(.65 .3 50)}\n')
  const own='a{color:green;color:color(display-p3 1 0 0)}'
  assert.equal(legacy(own),own+'\n')
})

test('dynamic channels, custom properties and unresolved color spaces stay intact',()=>{
  const css='a{--brand:lab(50 0 0);color:oklab(none 0 0);color:color(--profile 1 0 0);background:lch(20 var(--c) 60)}'
  assert.equal(legacy(css),css+'\n')
})
