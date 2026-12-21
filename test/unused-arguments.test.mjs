import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const simplify=(input,options={})=>transformSync(input,{loader:'tsx',minifySyntax:true,...options}).code

test('unused JSX reads the component and evaluates property values exactly once',()=>{
  assert.equal(simplify('<Final value={42}/>'),'Final;\n')
  assert.equal(simplify('<Final value={f()}/>'),'Final, f();\n')
  assert.equal(simplify('<div value={f()} b={g()}/>'),'f(), g();\n')
  assert.equal(simplify('<div value={42}/>'),'')
  assert.equal(simplify('<X.Y value={42}/>'),'X.Y;\n')
  assert.equal(simplify('<Final value={42}/>',{jsxSideEffects:true}),'React.createElement(Final, { value: 42 });\n')
  assert.equal(simplify('export const el=<Final value={42}/>'),'export const el = /* @__PURE__ */ React.createElement(Final, { value: 42 });\n')
  assert.throws(Function(simplify('<Missing value={42}/>')),ReferenceError)
})

test('an annotated call discards containers and keeps the order and exceptions of the values',()=>{
  assert.equal(simplify('/* @__PURE__ */ f({a:1,b:2})'),'')
  assert.equal(simplify('let x=(/* @__PURE__ */ make({k:f()}, [g(),42]),2)'),'let x = (f(), g(), 2);\n')
  for(const minifyWhitespace of [true,false]){
    const code=simplify('const actions=[];function note(n){actions.push(n);return n}'+
      'function use(){actions.push(0)}; /* @__PURE__ */ use({a:note(1),b:[note(2),{v:note(3)}]},note(4));return actions',{minifyWhitespace})
    assert.deepEqual(Function(code)(),[1,2,3,4])
    const fails=simplify('function f(){}; /* @__PURE__ */ f({key:missing})',{minifyWhitespace})
    assert.throws(Function(fails),ReferenceError)
  }
})

test('spread, computed keys and accessors keep their observable behavior',()=>{
  for(const minifyWhitespace of [true,false]){
    const source='const events=[];function f(){};'+
      'const key={toString(){events.push(1);return "k"}};'+
      'const spread={get k(){events.push(3);return 1}};'+
      'const seq={*[Symbol.iterator](){events.push(4);yield 10}};'+
      '/* @__PURE__ */ f({[key]:events.push(2)},{...spread},[...seq],{get y(){events.push(0)}});return events'
    assert.deepEqual(Function(simplify(source,{minifyWhitespace}))(),[1,2,3,4])
  }
})

test('multiline JSX trims ECMAScript whitespace before it decodes entities',()=>{
  for(const loader of ['jsx','tsx']) {
    const compile=(body,options)=>transformSync('<p>'+body+'</p>',{loader,...options}).code
    for(const space of ['\v','\t','\f','\u00a0','\u1680','\u2002','\u202f','\u205f','\u3000','\ufeff']){
      assert.equal(compile('\n'+space+'\n'),'/* @__PURE__ */ React.createElement("p", null);\n')
      assert.equal(compile('one'+space+'\n'+space+'two'),'/* @__PURE__ */ React.createElement("p", null, "one two");\n')
    }
    for(const line of ['\r','\r\n','\n','\u2028','\u2029']){
      assert.equal(compile('one'+line+' two'),'/* @__PURE__ */ React.createElement("p", null, "one two");\n')
    }
    assert.equal(compile('\n&nbsp;\n'),'/* @__PURE__ */ React.createElement("p", null, "\u00a0");\n')
    assert.equal(compile('\u00a0x\u00a0'),'/* @__PURE__ */ React.createElement("p", null, "\u00a0x\u00a0");\n')
    assert.equal(compile('\n\u0085\n'),'/* @__PURE__ */ React.createElement("p", null, "\u0085");\n')
    assert.equal(compile('\n\u3000x\n',{jsx:'preserve'}),'<p>\n\u3000x\n</p>;\n')
  }
})

test('moving new expressions during simplification keeps calls on the original operands',()=>{
  const head='const events=[];class C { constructor(n){events.push(n)} method(){events.push(3)} }'+
    'function f(n){events.push(n)} function pure(){}'
  for(const minifyWhitespace of [false,true]){
    for(const value of ['new C(2).method()','[new C(2),f(3)]','{v:new C(2),w:f(3)}','[[new C(2)],f(3)]']){
      const code=simplify(head+';/* @__PURE__ */ pure(f(1),'+value+',f(4));return events',{minifyWhitespace})
      assert.deepEqual(Function(code)(),[1,2,3,4],code)
    }
  }
})
