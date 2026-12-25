import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code
const old=(source,syntax=true)=>transformSync(source,{loader:'css',minifyWhitespace:true,
  minifySyntax:syntax,supported:{'inset-property':false}}).code

test('zero dimensions preserve the browser support required by the original box value',()=>{
  // Dropping an unknown unit would make the last declaration override the fallback.
  assert.equal(min('a{margin:2em;margin:0lh 0lh;left:1px;left:0vi}'),
    'a{margin:2em;margin:0lh;left:1px;left:0vi}\n')
  assert.equal(min('a{border-radius:2px;border-radius:0rlh 0rlh;top:2%;top:0Q}'),
    'a{border-radius:2px;border-radius:0rlh;top:2%;top:0Q}\n')
  assert.equal(min('a{padding:0px 0dvh 0em 0dvh;margin:0ch 0% 0ch 0%}'),
    'a{padding:0 0dvh;margin:0ch 0%}\n')
  assert.equal(min('a{margin:0px 0em 0pt 0%;padding:0EX 0cm}'),
    'a{margin:0 0 0 0%;padding:0}\n')
})

test('physical sides combine only when they require the same set of units',()=>{
  assert.equal(min('a{padding-left:1cqi;padding-top:1cqi;padding-right:1cqi;padding-bottom:1cqi}'),
    'a{padding:1cqi}\n')
  assert.equal(min('a{margin-top:0dvh;margin-right:0dvh;margin-left:0dvh;margin-bottom:0dvh}'),
    'a{margin:0dvh}\n')
  assert.equal(min('a{margin:1PX;margin-top:2PX;padding:1em;padding-right:4PT}'),
    'a{margin:2PX 1PX 1PX;padding:1em 4PT 1em 1em}\n')
  for(const input of [
    'a{margin-top:1em;margin-right:1em;margin-bottom:1em;margin-left:0lh}',
    'a{padding-top:2cqi;padding-bottom:2cqi;padding-left:2cqb;padding-right:2cqb}',
    'a{margin-top:2svh;margin-bottom:2svh;margin-left:2svh;margin-right:2svh!important}',
    'a{left:5px;inset:1px 2px 3px 4px}',
    'a{padding:1px 2px 3px 4px;padding-left:-4px;padding-right:-2px}',
  ]) assert.equal(min(input,{preserveCSSSemantics:true}),input+'\n')
})

test('old inset targets cannot apply only the supported parts of a shorthand',()=>{
  for(const syntax of [false,true]){
    assert.equal(old('a{top:4px;inset:1px 2dvh}',syntax),'a{top:4px;inset:1px 2dvh}\n')
    assert.equal(old('a{left:auto;inset:3cqi 2%}',syntax),'a{left:auto;inset:3cqi 2%}\n')
    assert.equal(old('a{inset:3rem 2%}',syntax),'a{top:3rem;right:2%;bottom:3rem;left:2%}\n')
    assert.equal(old('a{inset:1svb 2svb!important}',syntax),
      'a{top:1svb!important;right:2svb!important;bottom:1svb!important;left:2svb!important}\n')
    assert.equal(old('a{inset:1e1px 2%}',syntax),
      syntax?'a{top:10px;right:2%;bottom:10px;left:2%}\n':'a{top:1e1px;right:2%;bottom:1e1px;left:2%}\n')
    for(const input of [
      'a{top:4px;inset:1px 2lh}', 'a{inset:0 1rlh}', 'a{inset:2vi 4px}', 'a{inset:1vb auto}',
      'a{inset:auto 2dvh}', 'a{inset:0 2rcap}', 'a{inset:1svi 2svb}', 'a{inset:1px 2fut}',
      'a{inset:1px var(--x)}', 'a{inset:1e+px}', 'a{inset:2.em}', 'a{inset:1px -2px auto 0 1px}',
    ]) assert.equal(old(input,syntax),input+'\n')
  }
})

test('logical shorthands collapse a single pair in flow order without crossing declarations',()=>{
  assert.equal(min('a{margin-inline:auto auto;margin-block:1dvh 1dvh;padding-block:0px 0em}'),
    'a{margin-inline:auto;margin-block:1dvh;padding-block:0}\n')
  assert.equal(min('a{inset-block:-.50em -.5em;inset-inline:auto auto!important;padding-inline:5% 5%}'),
    'a{inset-block:-.5em;inset-inline:auto!important;padding-inline:5%}\n')
  assert.equal(min('a{margin-block:1svmin 1svmin;inset-inline:1rcap 1rcap;padding-inline:1cqmax 1cqmax}'),
    'a{margin-block:1svmin;inset-inline:1rcap;padding-inline:1cqmax}\n')
  for(const input of [
    'a{margin-inline:1px 1px 1px}', 'a{padding-block:1px 2px 1px 2px}',
    'a{inset-inline:auto auto auto}', 'a{margin-inline:1px/1px}', 'a{padding-inline:-2px -2px}',
    'a{padding-block:auto auto}', 'a{margin-inline:1abc 1abc}', 'a{--box:0px 0px}',
    'a{margin-inline:var(--m) var(--m)}', 'a{padding-inline:0 0%}', 'a{inset-block:2px 1px}',
    'a{margin-inline:1px;margin-left:2px;margin-inline-end:3px}',
  ]) assert.equal(min(input),input+'\n')
})
