import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=source=>transformSync(source,{loader:'css',minify:true}).code

test('a zero length can still determine whether a transform overrides a fallback',()=>{
  assert.equal(min('.box{transform:translate(2px,3px);transform:translate(0lh,4px) rotate(0deg)}'),
    '.box{transform:translate(2px,3px);transform:translate(0lh,4px) rotate(0)}\n')
  assert.equal(min('.box{transform:translate(17px,0vi) translate3d(0rlh,0px,0em) translateZ(0Q) perspective(0ch)}'),
    '.box{transform:translate(17px,0vi) translate3d(0rlh,0,0) translateZ(0Q) perspective(0ch)}\n')
  assert.equal(min('.box{transform:translate(0RLH,0px) translate(0dvh,0px)}'),
    '.box{transform:translate(0RLH) translate(0dvh,0px)}\n')
})

test('zero offsets, blur and spread preserve the length units required by a shadow list',()=>{
  assert.equal(min('.box{box-shadow:1px 4px;box-shadow:inset 0lh 2px 0rlh 0px red,3px 0px 0px 0vi}'),
    '.box{box-shadow:1px 4px;box-shadow:inset 0lh 2px 0rlh red,3px 0 0 0vi}\n')
  assert.equal(min('.box{box-shadow:0px 0px 0lh red!important;transform:translate(1em,0CQI) translate(0bad,2px) scale(1,1)}'),
    '.box{box-shadow:0 0 0lh red!important;transform:translate(1em,0CQI) translate(0bad,2px) scale(1)}\n')
  assert.equal(min('.box{box-shadow:0px 0px 0px 0px black;transform:translate(0em,3px) rotate(0deg)}'),
    '.box{box-shadow:0 0 #000;transform:translateY(3px) rotate(0)}\n')
})

test('a comment must not create a percentage token after a negative number',()=>{
  const source='a{width:4px;width:-0/**/%;margin:-2/**/%;opacity:-1/**/%;color:rgb(-0/**/% 0 0);transform:translate(-0/**/%,3px)}'
  assert.equal(min(source),source+'\n')
  assert.equal(transformSync('a{width:-5/**/%;height:-0.5/**/%}',{loader:'css'}).code,
    'a {\n  width: -5/**/%;\n  height: -0.5/**/%;\n}\n')
  assert.equal(min('a{margin:-5%;width:+0/**/%;opacity:0/**/%}'),'a{margin:-5%;width:+0/**/%;opacity:0/**/%}\n')
})

test('box shadow compaction cannot join the tail of one numeric run to another',()=>{
  // CSS Syntax 3 §4.3.13 tokenizes the second dot and following digit
  // as a new number. The first two offsets can be valid without spaces.
  for(const source of [
    'a{box-shadow:0.0.1px 0 red}',
    'a{box-shadow:1px 2px;box-shadow:1+1px 0 red}',
    'a{box-shadow:1px 2px;box-shadow:+0..0 0 red}',
    'a{box-shadow:.10+1px 0 red,1.00e+2+1px 0 red}',
    'a{box-shadow:1E1.0em 0 red}',
  ]) assert.equal(min(source),source+'\n')
  assert.equal(min('a{box-shadow:0px +1px 0px,0px .5px 0px}'),'a{box-shadow:0 1px,0 .5px}\n')
})

test('comments cannot turn a delimiter into a signed fraction or an exponent',()=>{
  const source='a{width:8px;width:+/**/.5px;max-width:1e/**/+2px;height:.1E/**/+1em;animation:+/**/.1s}'
  assert.equal(min(source),source+'\n')
  assert.equal(min('a{--value:+/**/.5em;--power:-1e/**/+1px;--valid:1e+1px}'),
    'a{--value:+/**/.5em;--power:-1e/**/+1px;--valid:1e+1px}\n')
  assert.equal(transformSync('a{opacity:1e/**/+2;margin:-.2E/**/+2px}',{loader:'css'}).code,
    'a {\n  opacity: 1e/**/+2;\n  margin: -.2E/**/+2px;\n}\n')
  assert.equal(min('a{width:+.5px;height:1e+2px}'),'a{width:+.5px;height:100px}\n')
})
