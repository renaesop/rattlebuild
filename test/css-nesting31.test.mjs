import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(source,useIs=true)=>transformSync(source,{
  loader:'css',minifyWhitespace:true,supported:{nesting:false,'is-pseudo-class':useIs},
})
const compact=source=>transformSync(source,{loader:'css',preserveCSSSemantics:true,minify:true}).code

test('the implicit :has anchor applies to the element matched by the entire parent selector',()=>{
  // A .shell ancestor can enclose .item itself, with .row below .item.
  // Requiring a second .shell inside .item would change this match.
  assert.equal(lower('.shell .row{.item:has(&){color:red}}').code,
    '.item:has(:is(.shell .row)){color:red}\n')
  assert.equal(lower('.shell .row{.item:has(.choice&,&.hot,a&){color:red}}').code,
    '.item:has(:is(.shell .row).choice,:is(.shell .row).hot,a:is(.shell .row)){color:red}\n')
  assert.equal(lower('.shell .row{.item:has(& .desc,&+&){color:red}}').code,
    '.item:has(:is(.shell .row) .desc,:is(.shell .row)+:is(.shell .row)){color:red}\n')
  assert.equal(lower('.shell>.row{.item:has(.a,>&,+&,&){color:red}}').code,
    '.item:has(.a,>:is(.shell>.row),+:is(.shell>.row),:is(.shell>.row)){color:red}\n')
})

test('complex shadow arguments keep the original nesting instead of discarding a valid match',()=>{
  // :is() inherits the compound-only restriction inside these functions.
  for(const source of [
    '.shell .row{:host(&){display:block}}',
    '.shell .row{:host-context(&.wide){display:block}}',
    '.shell .row{slot::slotted(&){display:block}}',
    '.shell .row{:HOST(&){display:block}}',
    '.shell .row{:host(:where(&)){display:block}}',
    '.shell .row,.box{:host(&){display:block}}',
    ':where(.miss,:is(.shell .row)){:host(&){display:block}}',
    '.row:not(.missing .tag){:host(&){display:block}}',
    '.row:has(.tag){:host(&){display:block}}',
    '.shell .row,.box{&.tag{:host(&){display:block}}}',
  ]){
    const result=lower(source)
    assert.equal(result.code,source+'\n')
    assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column,w.location.length]),[
      ['unsupported-css-nesting',source.lastIndexOf('&'),1],
    ])
    assert.equal(result.warnings[0].notes[0].text,
      'The parent selector may not match in this compound-only context, even inside ":is(...)".')
  }
})

test('shadow fallback rolls back the affected style only, including superseded diagnostics',()=>{
  const source='.a{.b{color:red}}@media screen{.s .t{color:blue;.item:has(&){width:1px}:host(&){color:green}}}.c{.d{color:red}}'
  const result=lower(source,false)
  assert.equal(result.code,'.a .b{color:red}@media screen{.s .t{color:blue;.item:has(&){width:1px}:host(&){color:green}}}.c .d{color:red}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column]),[
    ['unsupported-css-nesting',source.lastIndexOf('&')],
  ])
  assert.throws(()=>transformSync(source,{loader:'css',supported:{nesting:false},
    logOverride:{'unsupported-css-nesting':'error'}}),error=>error.errors[0].id==='unsupported-css-nesting')
  assert.deepEqual(transformSync(source,{loader:'css'}).warnings,[])
})

test('nested scopes and decoded functional pseudo-classes keep independent anchors',()=>{
  assert.equal(lower('@scope (.region){.shell .row{.item:has(&){color:red}}}').code,
    '@scope(.region){.item:has(:is(:where(:scope) .shell .row)){color:red}}\n')
  assert.equal(lower('.shell .row{.item:h\\61s(&){color:red}}').code,
    '.item:has(:is(.shell .row)){color:red}\n')
  assert.equal(lower('.shell .row{.item:HAS(&){color:red}}').code,
    '.item:HAS(:is(.shell .row)){color:red}\n')
})

test('simple parent selectors and complex selector list arguments need no additional wrapper',()=>{
  for(const [source,expected] of [
    ['.row{.item:has(&){color:red}}','.item:has(.row){color:red}\n'],
    ['.row{slot::slotted(&){color:red}}','slot::slotted(.row){color:red}\n'],
    ['.row{:host-context(&){display:block}}',':host-context(.row){display:block}\n'],
    ['.row{:host(&){color:red}}',':host(.row){color:red}\n'],
    ['.shell .row{.item:is(&){color:red}}','.item:is(.shell .row){color:red}\n'],
    ['.shell .row{.item:not(&){color:red}}','.item:not(.shell .row){color:red}\n'],
    ['.shell .row{.item:has(:where(&)){color:red}}','.item:has(:where(.shell .row)){color:red}\n'],
    ['.shell .row{&:hover{color:red}}','.shell .row:hover{color:red}\n'],
  ]){
    const result=lower(source,false)
    assert.equal(result.code,expected)
    assert.deepEqual(result.warnings,[])
  }
})

test('targets without :is are warned at each required nesting selector',()=>{
  const result=lower('.shell .row{.item:has(&+&){color:red}}',false)
  assert.equal(result.code,'.item:has(:is(.shell .row)+:is(.shell .row)){color:red}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column,w.location.length]),[
    ['unsupported-css-nesting',22,1],['unsupported-css-nesting',24,1],
  ])
  assert.deepEqual(lower('.shell .row{.item:has(&){color:red}}').warnings,[])
})

test('root selectors, inherited specificity and token boundaries survive syntax minification',()=>{
  assert.equal(compact('& a,b{color:red}'),'& a,b{color:red}\n')
  assert.equal(compact('@media screen{& div{color:red}}'),'@media screen{& div{color:red}}\n')
  assert.equal(compact('& + a{color:red}'),'&+a{color:red}\n')
  assert.equal(compact('div,span:hover{@layer ui{&{color:red}}}'),
    'div,span:hover{@layer ui{&{color:red}}}\n')
  assert.equal(compact('div{&{color:red}color:green}'),'div{color:red;color:green}\n')
  const result=transformSync('a/**/b{color:red}',{loader:'css',preserveCSSSemantics:true,minify:true})
  assert.equal(result.code,'a/**/b{color:red}\n')
  assert.deepEqual(result.warnings.map(w=>[w.text,w.location.column]),[['Unexpected "b"',5]])
})
