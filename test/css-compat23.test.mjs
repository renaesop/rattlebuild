import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code

test('an adjacent dot can start a second value in a shorthand',()=>{
  assert.equal(min('a{gap:0.0.5em;border-width:0.000.25rem}'),'a{gap:0 .5em;border-width:0 .25rem}\n')
  assert.equal(min('a{gap:-0.0.5%;border-width:+0.0.5px}'),'a{gap:-0 .5%;border-width:+0 .5px}\n')
  assert.equal(min('a{gap:1.0em.5em;row-gap:.250em}'),'a{gap:1em.5em;row-gap:.25em}\n')
  assert.equal(min('a{gap:0.0/**/.5em}'),'a{gap:0/**/.5em}\n')
})

test('adjacent numbers must not turn an invalid declaration into a valid override',()=>{
  assert.equal(min('a{width:7px;width:1.00.5px;opacity:.2;opacity:.0.5}'),
    'a{width:7px;width:1 .5px;opacity:.2;opacity:0 .5}\n')
  assert.equal(min('a{max-width:1.000.5e2px;height:.00.3e-2rem}'),
    'a{max-width:1 .5e2px;height:0 .3e-2rem}\n')
  assert.equal(min('a{width:1.00.5px!important;--token:0.0.5}'),
    'a{width:1 .5px!important;--token:0.0.5}\n')
  for(const input of [
    'a{width:7px;width:0.;height:0.%;animation:x 1.s}',
    'a{opacity:.2;opacity:.5.1}',
    'a{color:rgba(1.0.5 0 0/.5)}',
  ]) assert.equal(min(input,{preserveCSSSemantics:true}),input+'\n')
})
