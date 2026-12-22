import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('a mix of engine targets lowers nullish arguments and keeps grouping for arithmetic',()=>{
  const source='invoke(a ?? b, c); list=[a ?? b]; f((a??b)+1)'
  const {code}=transformSync(source,{target:['chrome79','es2020']})
  assert.equal(code,'invoke(a != null ? a : b, c);\nlist = [a != null ? a : b];\nf((a != null ? a : b) + 1);\n')
  const evaluate=Function('a','b','c','const r=[];let list;function invoke(x,y){r.push(x,y)}function f(x){r.push(x)}'+code+'return [...r,...list]')
  assert.deepEqual(evaluate(0,42,7),[0,7,1,0])
  assert.deepEqual(evaluate(null,42,7),[42,7,43,42])
  assert.equal(transformSync('f(a ?? b)',{target:['es2020','chrome80']}).code,'f(a ?? b);\n')
})

test('the default JS and TS charset escapes identifiers and string values but preserves raw templates and regular expressions',()=>{
  for(const loader of ['js','ts']) {
    const source='const π="猫";return [π,/猫/.test(π),String.raw`猫`]'
    const {code}=transformSync(source,{loader})
    assert.equal(code,'const \\u03C0 = "\\u732B";\nreturn [\\u03C0, /猫/.test(\\u03C0), String.raw`猫`];\n')
    assert.deepEqual(Function(code)(),['猫',true,'猫'])
    assert.equal(transformSync('let π = "猫"',{loader,charset:'utf8'}).code,'let π = "猫";\n')
  }
})

test('renaming resolves escaped identifiers before division and preserves untouched key spellings',()=>{
  const source='function f(比较长的参数){return {比较长的参数,π:比较长的参数/2}}return f(84)'
  for(const options of [{minify:true},{minifyIdentifiers:true,charset:'ascii'}]){
    const {code}=transformSync(source,options)
    assert.match(code,/\\u03C0:/)
    assert.match(code,/\\u6BD4\\u8F83/)
    assert.deepEqual(Function(code)(),{比较长的参数:84,π:42})
  }
  assert.equal(Function(transformSync(String.raw`let \u03C0=84;return \u03C0/2`,{minify:true}).code)(),42)
  const r=transformSync('const π=42; return {π}.π',{mangleProps:/π/,mangleCache:{}})
  assert.deepEqual(r.mangleCache,{π:'a'})
  assert.equal(Function(r.code)(),42)
})
