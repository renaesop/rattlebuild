import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const shrink=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code

test('four physical sides collapse clockwise in any declaration order',()=>{
  assert.equal(shrink('a{margin-bottom:1px;margin-left:auto;margin-top:1px;margin-right:auto}'),
    'a{margin:1px auto}\n')
  assert.equal(shrink('a{padding-right:2px!important;padding-top:1px!important;padding-bottom:3px!important;padding-left:4px!important}'),
    'a{padding:1px 2px 3px 4px!important}\n')
  assert.equal(shrink('a{left:4Q;right:2Q;top:1Q;bottom:3Q}'),'a{inset:1Q 2Q 3Q 4Q}\n')
  assert.equal(shrink('a{margin-right:0px;padding-top:0em;margin-left:0%}'),
    'a{margin-right:0;padding-top:0;margin-left:0%}\n')
})

test('physical sides retain authored fallback and cascade boundaries',()=>{
  for(const input of [
    'a{left:5px;inset:1px 2px 3px 4px}',
    'a{padding:1px 2px 3px 4px;padding-left:-4px;padding-right:-2px}',
    'a{margin-left:1px;margin-right:2px;margin-top:3px!important;margin-bottom:4px}',
    'a{padding-top:2px;padding-right:3px;padding-left:4px;padding-bottom:var(--x)}',
    'a{margin-top:1Q;margin-left:2Q;margin-right:3Q;margin-bottom:0}',
    'a{margin-top:1px;margin-left:2px;margin-inline-start:0;margin-right:3px;margin-bottom:0}',
    'a{padding-top:1px;padding-left:2px;padding-right:3px;padding-bottom:auto}',
  ]) assert.equal(shrink(input,{preserveCSSSemantics:true}),input+'\n')
})
