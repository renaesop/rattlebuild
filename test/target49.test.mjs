
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync,printParsed} from '../index.mjs'

test('function and class property accesses are grouped on affected WebKit targets only',()=>{
  for(const [expression,printed] of [
    ['class{}','class {\n}'],['function(){}','function() {\n}'],
    ['function*(){}','function* () {\n}'],['async function(){}','async function() {\n}'],
    ['async function*(){}','async function* () {\n}']
  ]){
    const input='send('+expression+'.x=7)'
    for(const options of [{target:'safari16.2'},{target:['chrome120','safari16.2']},{supported:{'function-or-class-property-access':false}}]){
      assert.equal(transformSync(input,options).code,'send(('+printed+').x = 7);\n')
      const log=[]
      Function('send',transformSync(input,{...options,minify:true}).code)(v=>log.push(v))
      assert.deepEqual(log,[7])
    }
    for(const options of [{target:'safari16.3'},{target:'esnext'},{target:'ios15'},
      {target:'safari16.2',supported:{'function-or-class-property-access':true}}]){
      assert.equal(transformSync(input,options).code,'send('+printed+'.x = 7);\n')
    }
  }
  const options={target:'safari16.2'}
  assert.equal(transformSync('read(class{}[key()])',options).code,'read((class {\n})[key()]);\n')
  assert.equal(transformSync('read(function(){}?.[key()])',options).code,'read((function() {\n})?.[key()]);\n')
  assert.equal(transformSync('read({m(){}}.x)',options).code,'read({ m() {\n} }.x);\n')
  assert.equal(transformSync('read(function(){}())',options).code,'read(function() {\n}());\n')
  assert.throws(()=>transformSync('read(class{}.x)',{supported:{'function-or-class-property-access':1}}),/boolean/)
})

test('older typeof implementations cannot rely on the lexical order of modern result strings',async()=>{
  const source='a=typeof b !== "undefined"'
  const print=options=>transformSync(source,{...options,minifySyntax:true}).code
  for(const options of [{target:'es2019'},{target:'ie11'},{target:['chrome110','es2018']},
    {supported:{'typeof-exotic-object-is-object':false}}]){
    assert.equal(print(options),'a = typeof b != "undefined";\n')
    assert.equal((await printParsed('return "undefined"===typeof v',{...options,minifySyntax:true})).code,
      'return typeof v == "undefined";\n')
  }
  for(const options of [{},{target:'es2020'},{target:'chrome11'},
    {target:'ie11',supported:{'typeof-exotic-object-is-object':true}}]){
    assert.equal(print(options),'a = typeof b < "u";\n')
  }
  for(const target of ['es2019','es2020']){
    const printed=transformSync('return typeof obj.v!=="undefined"',{target,minify:true}).code
    let reads=0
    assert.equal(Function('obj',printed)({get v(){reads++;return null}}),true)
    assert.equal(reads,1)
    assert.equal(Function(transformSync('return typeof missing==="undefined"',{target,minify:true}).code)(),true)
  }
})

test('target options survive bundling, annotations, defines and repeated compilations',()=>{
  const source='send(function(){}.x=VALUE,typeof other==="undefined");'
  for(const target of [['es2019','safari16.2'],'esnext',['es2019','safari16.2']]){
    const opts={bundle:true,format:'esm',write:false,entryPoints:['a.js'],files:{'a.js':source},
      define:{VALUE:'9'},pure:['unused'],minifySyntax:true,target}
    const text=buildSync(opts).outputFiles[0].text
    if(Array.isArray(target)){
      assert.match(text,/\(function\(\) \{\n\}\)\.x/)
      assert.match(text,/typeof other == "undefined"/)
    }else{
      assert.doesNotMatch(text,/\(function\(\) \{\n\}\)\.x/)
      assert.match(text,/typeof other > "u"/)
    }
    const log=[]
    Function('send',text)((...args)=>log.push(args))
    assert.deepEqual(log,[[9,true]])
  }
})

test('standalone compact output ends in one LF without changing a raw printer fragment or an empty file',async()=>{
  for(const options of [{minify:true},{minifyWhitespace:true}]){
    assert.equal(transformSync('send(1)',options).code,'send(1);\n')
    assert.equal(transformSync('',options).code,'')
    assert.equal(transformSync('send(1)',{...options,footer:'finish();'}).code,'send(1);\nfinish();\n')
    assert.equal(transformSync('send(1)',{...options,sourcemap:'external'}).code,'send(1);\n')
    assert.equal((await printParsed('send(1)',options,{runtimeImports:true})).code,'send(1);')
  }
  assert.equal(transformSync('a=typeof b!=="undefined"',{target:'es2019',minify:true}).code,'a=typeof b!="undefined";\n')
})
