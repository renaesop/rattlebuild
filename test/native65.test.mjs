import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const dump=async (input,options)=>(await printParsed(input,options)).code

test('conditional function declarations retain both bindings in the parser view across target passes',async()=>{
  const src='if (ok) function read() {return 4}'
  assert.equal(await dump(src,{target:'es2015'}),'if (ok) {\n  let read = function() {\n    return 4;\n  };\n  var read = read;\n}\n')
  assert.equal(await dump(src,{target:'es5'}),'if (ok) {\n  var read = function() {\n    return 4;\n  };\n  var read = read;\n}\n')
  const mixed='var __rb_set0=7; if(flag) function get(){return 2**3} else function get(){return 4}'
  const print=await dump(mixed,{target:'es2015'})
  assert.match(print,/__pow\(2, 3\)/)
  assert.doesNotMatch(print,/\*\*/)
  assert.equal(print.match(/var get = get;/g)?.length,2)
  assert.doesNotMatch(print,/__rb_set[1-9]/)
  for(const target of ['es5','es2015','esnext']){
    const code=transformSync(mixed+';return [get(),__rb_set0]',{target}).code
    assert.deepEqual(Function('flag',code)(true),[8,7])
    assert.deepEqual(Function('flag',code)(false),[4,7])
    await assert.rejects(dump('"use strict"; '+src,{target}),/strict mode/)
  }
})

test('var declarations in dead function bodies do not leak into a surrounding branch',async()=>{
  const src='if (1) keep(); else {function keep(){var hidden}}'
  assert.equal(await dump(src,{minifySyntax:true}),'if (1) keep();\nelse\n  var keep;\n')
  for(const minifyWhitespace of [true,false]){
    const source='if (1) {} else {let f=function(){var outside};var hoisted=f}return [outside,hoisted]'
    const code=transformSync(source,{minifySyntax:true,minifyWhitespace}).code
    assert.doesNotMatch(code,/function/)
    assert.deepEqual(Function('outside',code)(7),[7,undefined])
    assert.throws(Function(code),ReferenceError)
  }
})

test('a sole block function can bind the outer variable directly if it cannot reference itself',async()=>{
  const source='while (ready()) {function tick(){return 3}}'
  assert.equal(await dump(source,{minifySyntax:true}),'for (; ready(); )\n  var tick = function() {\n    return 3;\n  };\n')
  for(const minify of [false,true]){
    const src='let n=0;while(n++<2){function run(){return run}}const a=run;run=null;return a()===a'
    assert.equal(Function(transformSync(src,{minify}).code)(),true)
    const strict='"use strict";let n=0;while(n++<1){function x(){}}return typeof x'
    assert.equal(Function(transformSync(strict,{minify}).code)(),'undefined')
  }
})

test('a spread argument that has already disappeared enables inlining parameterless arrows',async()=>{
  assert.equal(await dump('(()=>read())(...[])',{minifySyntax:true}),'read();\n')
  for(const minify of [true,false]){
    const source='let n=0;(()=>n++)(...{*[Symbol.iterator](){n+=10;yield 2}});return n'
    assert.equal(Function(transformSync(source,{minify,minifySyntax:true}).code)(),11)
    const code=transformSync('(() => missing)(...items)',{minify,minifySyntax:true}).code
    assert.throws(()=>Function('items',code)({[Symbol.iterator](){throw new Error("iterator")}}),/iterator/)
  }
})

test('a dynamic import can precede a read of an unchanged parameter in a returned array',async()=>{
  const flags={minifySyntax:true}
  assert.equal(await dump('function load(x,id){const old=x;return [import(id),old]}',flags),
    'function load(x, id) {\n  return [import(id), x];\n}\n')
  const source='function load(x,id){let saved=x;return [import(id),saved]}return load'
  const code=transformSync(source,flags).code
  const [promise,saved]=Function(code)()(42,{toString(){throw Error("specifier")}})
  await assert.rejects(promise,/specifier/)
  assert.equal(saved,42)
  const mutating='function f(x){let saved=x;return [x=2,saved]}return f(1)'
  assert.deepEqual(Function(transformSync(mutating,flags).code)(),[2,1])
})

test('only two explicitly pure zero-argument parameter calls can commute across an addition',async()=>{
  const flags={minifySyntax:true}
  const source='function combine(a,b){let x=/* @__PURE__ */ a(); /* @__PURE__ */ b()+x}'
  assert.equal(await dump(source,flags),'function combine(a, b) {\n  /* @__PURE__ */ b() + /* @__PURE__ */ a();\n}\n')
  for(const [input,ignoreAnnotations] of [[source,true],[source.replace('/* @__PURE__ */ a','a'),false],[source.replace('/* @__PURE__ */ b','b'),false]]){
    const order=[]
    const code=transformSync(input+';return combine',{minifySyntax:true,ignoreAnnotations}).code
    Function(code)()(()=>order.push(1),()=>order.push(2))
    assert.deepEqual(order,[1,2])
  }
})
