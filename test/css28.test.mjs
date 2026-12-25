import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code
const old=source=>transformSync(source,{loader:'css',preserveCSSSemantics:true,minifyWhitespace:true,
  supported:{nesting:false,'is-pseudo-class':false}})

test('discard an earlier exact declaration while retaining fallback order and priority',()=>{
  assert.equal(min('a{display:grid;display:flex;display:grid}'),'a{display:flex;display:grid}\n')
  assert.equal(min('a{display:grid;display:flex;display:grid;display:flex}'),'a{display:grid;display:flex}\n')
  assert.equal(min('.x{height:1px;display:block;height:1px}'),'.x{display:block;height:1px}\n')
  assert.equal(min('a{color:red!important;color:green;color:red!important}'),
    'a{color:green;color:red!important}\n')
  assert.equal(min('a{color:var(--tone);color:green;color:var(--tone)}'),
    'a{color:green;color:var(--tone)}\n')
  assert.equal(transformSync('a { color: red; color: green; color: red }',{loader:'css',minifySyntax:true}).code,
    'a {\n  color: green;\n  color: red;\n}\n')
  assert.equal(transformSync('a{color:red;color:green;color:red}',{loader:'css',minifyWhitespace:true}).code,
    'a{color:red;color:green;color:red}\n')
})

test('collapse repeated flat rules within the same selector run, never the last winner',()=>{
  assert.equal(min('a{color:red}a{color:green}a{color:red}'),'a{color:green}a{color:red}\n')
  assert.equal(min('@media screen{a{color:red}a{color:green}a{color:red}}'),
    '@media screen{a{color:green}a{color:red}}\n')
  assert.equal(min('.x{display:grid}.x{display:flex}.x{display:grid}.y{display:grid}'),
    '.x{display:flex}.x,.y{display:grid}\n')
})

test('priority, custom property values, nested scopes and legal comments stay distinct',()=>{
  for(const input of [
    'a{color:red!important;color:green;color:red}',
    'a{display:grid;display:flex;display:-webkit-box}',
    'a{--x: 1;--x: 2;--x: 1}',
    'a{color:red;/*! keep */color:red}',
    'a{color:red;@media print{color:green}color:red}',
    'a{color:red;.child{color:green}color:red}',
    'a{color:red}b{color:green}a{color:red}',
    'a{color:red}a{color:green!important}a{color:red!important}',
    '@layer a{a{color:red}}@layer b{b{color:green}}@layer a{a{color:red}}',
  ]) assert.equal(min(input),input+'\n')
})

test('shadow host arguments contribute their specificity in addition to the pseudo-class',()=>{
  assert.equal(min(':host(.wide),.panel.active{&{display:block}}'),':host(.wide),.panel.active{display:block}\n')
  assert.equal(min(':host-context(#app),#app.root{&{display:block}}'),':host-context(#app),#app.root{display:block}\n')
  assert.equal(min(':host(:where(.on)),.pane{&{display:block}}'),':host(:where(.on)),.pane{display:block}\n')
  assert.equal(min(':host(.wide),.panel{&{display:block}}',{preserveCSSSemantics:true}),':host(.wide),.panel{&{display:block}}\n')
  assert.equal(min(':host-context(#app),#app{&{display:block}}',{preserveCSSSemantics:true}),':host-context(#app),#app{&{display:block}}\n')
})

test('old targets must preserve the maximum shadow selector specificity at every ampersand',()=>{
  const result=old(':host(#hero),.card{&>.item{color:red}}')
  assert.equal(result.code,':is(:host(#hero),.card)>.item{color:red}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column]),[['unsupported-css-nesting',19]])
  assert.equal(old(':host-context(.dark),.item{&+&{color:red}}').code,
    ':is(:host-context(.dark),.item)+:is(:host-context(.dark),.item){color:red}\n')
  const same=old(':host(.wide),.panel.active{&>.title{color:red}}')
  assert.equal(same.code,':host(.wide)>.title,.panel.active>.title{color:red}\n')
  assert.deepEqual(same.warnings,[])
})

test('a forgiving :is list can lose its highest weight when a branch is unsupported',()=>{
  const source='.x:is(#hero:future,.low),#thing.top.high{&>.card{color:red}}'
  const result=old(source)
  assert.equal(result.code,':is(.x:is(#hero:future,.low),#thing.top.high)>.card{color:red}\n')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.column]),[['unsupported-css-nesting',41]])
  const known=old('.x:is(#hero:hover,.low),#thing.top.high{&>.card{color:red}}')
  assert.equal(known.code,'.x:is(#hero:hover,.low)>.card,#thing.top.high>.card{color:red}\n')
  assert.deepEqual(known.warnings,[])
  assert.equal(old('.x::before,.a,.b{&>.card{color:red}}').code,'.a>.card,.b>.card{color:red}\n')
})
