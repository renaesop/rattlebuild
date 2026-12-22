import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=src=>transformSync(src).code

test('a final array separator is distinct from an elision',()=>{
  assert.equal(print('[1,];[1,2,];[1,,];[,];[,,];[1,2,,]'),
    '[1];\n[1, 2];\n[1, ,];\n[,];\n[, ,];\n[1, 2, ,];\n')
  for(const options of [{},{minify:true}]) {
    let value
    Function('take',transformSync('take([,[1,],2,,])',options).code)(v=>value=v)
    assert.equal(value.length,4)
    assert.equal(0 in value,false)
    assert.deepEqual(value[1],[1])
    assert.equal(3 in value,false)
  }
})

test('leading element comments make the whole array multiline and stay with a spread',()=>{
  assert.equal(print('let data=[1, // second\n 2, /* rest */...other,]'),
    'let data = [\n  1,\n  // second\n  2,\n  /* rest */\n  ...other\n];\n')
  assert.equal(print('const a=[/*empty*/]'),'const a = [\n  /*empty*/\n];\n')
  assert.equal(print('log([// first\nfn(), // nested\n[/* value */1]])'),
    'log([\n  // first\n  fn(),\n  // nested\n  [\n    /* value */\n    1\n  ]\n]);\n')
  assert.throws(()=>print('[first,/* no closing bracket */'),/Expected|Unexpected/)
})
