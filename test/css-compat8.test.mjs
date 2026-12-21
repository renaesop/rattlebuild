import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {build} from '../index.mjs'

async function styles(source) {
  const result=await build({
    files:{'theme_module.css':source,'main.js':'import styles from "./theme_module.css"; export default styles'},
    loader:{'.css':'local-css'},
    entryPoints:['main.js'],plugins:[],bundle:true,format:'cjs',outfile:'bundle.js',write:false,minifyWhitespace:true,
  })
  const module={exports:{}}
  runInNewContext(result.outputFiles.find(f=>f.path.endsWith('.js')).text,{module,exports:module.exports})
  return {names:{...module.exports.default},css:result.outputFiles.find(f=>f.path.endsWith('.css')).text}
}

test('CSS module exports use decoded names and keep attributes, literal text and values intact',async()=>{
  const input='.b\\75 tton[data-x=".hint"], #panel{content:".button";opacity:.5;color:#abc;--preview:.item}'
  assert.deepEqual(await styles(input),{
    names:{button:'theme_module_button',panel:'theme_module_panel'},
    css:'.theme_module_button[data-x=".hint"],#theme_module_panel{content:".button";opacity:.5;color:#abc;--preview:.item}',
  })
})

test('functional and bare scopes restore local mode in selector lists and nested functions',async()=>{
  const input=':global(.theme) .a:is(.b,:global(.c)),:global .d :local(.e){color:red}'
  assert.deepEqual(await styles(input),{
    names:{a:'theme_module_a',b:'theme_module_b',e:'theme_module_e'},
    css:'.theme .theme_module_a:is(.theme_module_b,.c),.d .theme_module_e{color:red}',
  })
})

test('CSS module compositions expand dependencies first and deduplicate transitive references',async()=>{
  const input='.button{composes:main base;composes:active from global;color:red}'+
    '.main{composes:base;display:flex}.base{padding:1px}'
  assert.deepEqual(await styles(input),{
    names:{base:'theme_module_base',main:'theme_module_base theme_module_main',
      button:'theme_module_base theme_module_main active theme_module_button'},
    css:'.theme_module_button{color:red}.theme_module_main{display:flex}.theme_module_base{padding:1px}',
  })
})

test('CSS module rewriting visits nested rules but leaves declaration blocks and global ids intact',async()=>{
  const input='@media print{.page{--demo:{.x{a:b}};&:hover .child:global(#plain){color:red}}}'
  assert.deepEqual(await styles(input),{
    names:{page:'theme_module_page',child:'theme_module_child'},
    css:'@media print{.theme_module_page{--demo:{.x{a:b}};&:hover .theme_module_child#plain{color:red}}}',
  })
})

test('standalone local-css keeps the source distinct from ordinary CSS',async()=>{
  const source=':global(.frame) .item{color:red}'
  const {outputFiles}=await build({stdin:{loader:'local-css',contents:source},plugins:[],write:false,minifyWhitespace:true})
  assert.equal(outputFiles[0].text,'.frame .stdin_item{color:red}')
})

test('an explicit global selector cannot silently alias a generated class',async()=>{
  const input=':global(.theme_module_button){color:blue}.button{color:red}'
  assert.deepEqual(await styles(input),{
    names:{button:'theme_module__button'},
    css:'.theme_module_button{color:blue}.theme_module__button{color:red}',
  })
})

test('scope and selector support tests share the CSS module binding',async()=>{
  const input='@scope (:is(.card,:global(.parent))) to (.end){.child{margin:0}}'+
    '@supports selector(.card){.child{display:flex}}'
  assert.deepEqual(await styles(input),{
    names:{card:'theme_module_card',end:'theme_module_end',child:'theme_module_child'},
    css:'@scope(:is(.theme_module_card,.parent))to (.theme_module_end){.theme_module_child{margin:0}}'+
      '@supports selector(.theme_module_card){.theme_module_child{display:flex}}',
  })
})

test('invalid CSS module scopes and invalid compositions do not emit partial selectors',async()=>{
  await assert.rejects(styles('.a:global(){color:red}'),/selector scope/)
  await assert.rejects(styles('.a{composes:b from wrong;color:red}'),/composes/)
})

test('escaped digits and object property names remain distinct CSS module keys',async()=>{
  const input='.__proto__,.constructor,.\\31 23{color:red}'
  assert.deepEqual(await styles(input),{
    names:{['__proto__']:'theme_module___proto__',constructor:'theme_module_constructor','123':'theme_module_123'},
    css:'.theme_module___proto__,.theme_module_constructor,.theme_module_123{color:red}',
  })
})
