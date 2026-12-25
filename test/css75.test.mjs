import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(source,is=true,extra={})=>transformSync(source,{
  loader:'css',preserveCSSSemantics:true,minify:true,supported:{nesting:false,'is-pseudo-class':is},...extra,
})

test('a malformed parent list cannot become a forgiving :is() while lowering a nested rule',()=>{
  const source='a/**/b,.valid{.child{color:red}}.tail{.item{height:1px}}'
  for(const is of [true,false]) {
    const {code,warnings}=lower(source,is)
    assert.equal(code,'a/**/b,.valid{.child{color:red}}.tail .item{height:1px}\n')
    assert.deepEqual(warnings.map(w=>[w.id,w.text,w.location.column,w.location.length]),[
      ['css-syntax-error','Unexpected "b"',5,1],
    ])
  }
  assert.throws(()=>lower(source,true,{logOverride:{'css-syntax-error':'error'}}),
    error=>error.errors[0].id==='css-syntax-error' && error.errors[0].location.column===5)
})

test('invalid compound boundaries stay invalid across media and nested parent lists',()=>{
  for(const [parent,warning] of [
    ['[role]div','Unexpected "div"'],
    ['a:not(.off)div','Unexpected "div"'],
    ['#42','Unexpected "#42"'],
    ['.bad . x','Expected identifier but found whitespace'],
    ['.bad : hover','Expected identifier but found whitespace'],
    ['.bad:not()','Unexpected ")"'],
  ]) {
    const broken=parent+',.valid{&:hover{color:red}}'
    const result=lower('@media print{'+broken+'.ok{.x{margin:0}}}')
    assert.equal(result.code,'@media print{'+broken+'.ok .x{margin:0}}\n')
    assert.deepEqual(result.warnings.map(w=>w.text),[warning])
  }
  const nested=lower('.outer{a/**/b,.valid{.x{color:red}}.item{color:green}}')
  assert.equal(nested.code,'.outer{a/**/b,.valid{.x{color:red}}}.outer .item{color:green}\n')
  assert.deepEqual(nested.warnings.map(w=>w.text),['Unexpected "b"'])
})

test('valid comments and forgiving lists retain parent specificity',()=>{
  const result=lower('a/**/.on,#hot{.x{margin:0}}.panel:is(a/**/b,.ok),.tile{&:hover{color:red}}')
  assert.equal(result.code,':is(a.on,#hot) .x{margin:0}:is(.panel:is(a/**/b,.ok),.tile):hover{color:red}\n')
  assert.deepEqual(result.warnings,[])
})

test('invalid attribute syntax and separated function tokens cannot activate a valid sibling',()=>{
  for(const input of [
    '#hot/**/div,.ok{.item{color:red}}',
    'a:not/**/(.hidden),.ok{.item{color:red}}',
    '[item flag],.ok{.item{color:red}}',
    '[],.ok{.item{color:red}}',
  ]) assert.equal(lower(input).code,input+'\n')
  assert.equal(lower('[name=card],div{.item{padding:0}}').code,':is([name=card],div) .item{padding:0}\n')
})

test('warnings for copied CSS retain input UTF-8 positions after selectors grow or shrink',()=>{
  const grow=lower('.é,.long{.x{color:red}}a/**/b,.ok{.x{color:red}}')
  assert.deepEqual(grow.warnings.map(w=>[w.location.line,w.location.column,w.location.length]),[[1,29,1]])
  const shrink=lower('.a{.x{color:red}}a/**/b,.ok{.x{color:red}}')
  assert.deepEqual(shrink.warnings.map(w=>[w.location.line,w.location.column]),[[1,22]])
  const multiline=lower('.a,.long{.x{widht:1px}\n.y{color:blue}}\na/**/b,.v{.x{color:red}}')
  assert.deepEqual(multiline.warnings.map(w=>[w.id,w.location.line,w.location.column,w.location.length]),[
    ['unsupported-css-property',1,12,5],['css-syntax-error',3,5,1],
  ])
})

test('discarded shadow rewrites cannot leave offset mappings on the next rule',()=>{
  const result=lower('.shell .row{.item:has(&){widht:1px}:host(&){color:green}}.a,.b{.x{widht:2px}}',false)
  assert.equal(result.code,'.shell .row{.item:has(&){widht:1px}:host(&){color:green}}.a .x,.b .x{widht:2px}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column,w.location.length]),[
    ['unsupported-css-nesting',41,1],['unsupported-css-property',25,5],['unsupported-css-property',66,5],
  ])
})
