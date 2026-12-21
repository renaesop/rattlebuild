import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

const css=(s,target,opts={})=>transformSync(s,{loader:'css',target,minifyWhitespace:true,...opts}).code

test('prefixes use browser thresholds and ignore JS versions',()=>{
  const s='.x{appearance:none}'
  for(const t of ['es5','node12','esnext','chrome84','firefox80','ios15.4','safari15.10',undefined])
    assert.equal(css(s,t),s+'\n')
  for(const t of ['chrome83','ios15.3','safari15.3','opera72'])
    assert.equal(css(s,t),'.x{-webkit-appearance:none;appearance:none}\n')
  assert.equal(css(s,['chrome100','firefox79','chrome77']),'.x{-webkit-appearance:none;-moz-appearance:none;appearance:none}\n')
  assert.equal(css('x{user-select:none}', 'ie11'),'x{-ms-user-select:none;user-select:none}\n')
  assert.equal(css('x{user-select:none}', 'safari17'),'x{-webkit-user-select:none;user-select:none}\n')
  assert.throws(()=>css(s,'safari?'),/target/)
})

test('fallback values preserve importance and only match complete keywords',()=>{
  const targets=['edge14','firefox30','safari12']
  const s='a{position:sticky!important;position:fixed;background-clip:text;background-clip:var(--clip);user-select:none;width:stretch}'
  const expected='a{position:-webkit-sticky!important;position:sticky!important;position:fixed;-webkit-background-clip:text;-ms-background-clip:text;background-clip:text;background-clip:var(--clip);-webkit-user-select:none;-moz-user-select:-moz-none;-ms-user-select:none;user-select:none;width:-webkit-fill-available;width:stretch}'
  assert.equal(css(s,targets),expected+'\n')
  assert.equal(css(expected,targets),expected+'\n')
  assert.equal(css('p{mask-composite:add,subtract,intersect,exclude!important}', 'chrome119'),
    'p{-webkit-mask-composite:source-over,source-out,source-in,xor!important;mask-composite:add,subtract,intersect,exclude!important}\n')
  assert.equal(css('p{mask-composite:var(--mode,add),exclude}', 'chrome119'),
    'p{-webkit-mask-composite:var(--mode,add),xor;mask-composite:var(--mode,add),exclude}\n')
})

test('author prefixes suppress duplicates per block, including later declarations',()=>{
  const s='a{appearance:none;-webkit-appearance:auto;--v:{appearance:test};content:"appearance:none"}b{appearance:auto;appearance:none}'
  const expected='a{appearance:none;-webkit-appearance:auto;--v:{appearance:test};content:"appearance:none"}b{-webkit-appearance:auto;appearance:auto;-webkit-appearance:none;appearance:none}'
  assert.equal(css(s,'chrome80'),expected+'\n')
  assert.equal(css(expected,'chrome80'),expected+'\n')
  assert.equal(css('p{appearance:none}', 'firefox79',{minifyWhitespace:false}),
    'p {\n  -moz-appearance: none;\n  appearance: none;\n}\n')
  assert.equal(css('p{user-select:none}', 'safari16',{minify:true}),
    'p{-webkit-user-select:none;user-select:none}\n')
})

test('targets propagate through virtual style imports and file builds',()=>{
  const files={'main.js':'import "./app.css"','app.css':'p{user-select:none}'}
  for(const extra of [{},{metafile:true}]) {
    const output=buildSync({entryPoints:['main.js'],files,outdir:'out',write:false,bundle:true,minify:true,target:'safari16',...extra})
    assert.equal(output.outputFiles.find(f=>f.path.endsWith('.css')).text,'p{-webkit-user-select:none;user-select:none}')
  }
})
