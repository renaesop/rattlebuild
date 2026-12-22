import test from 'node:test'
import assert from 'node:assert/strict'
import { transformSync, printParsed } from '../index.mjs'

const ts = { loader: 'ts' }
const compile = (source, options) => transformSync(source, { ...ts, ...options }).code
const run = (source, options) => Function(compile(source, options))()

test('constant enum reads work before declaration, in closures and with literal keys', async () => {
  const source = 'const first = Color.Red; enum Color { Red=4, Blue } return [first,Color["Blue"],Color?.Red,Color[5]]'
  // Numeric reverse-map reads must stay on the enum object.
  for (const minify of [false,true]) assert.deepEqual(run(source,{minify}), [4,5,4,'Blue'])
  const printed = await printParsed('enum Mode { Fast=7 } result=[Mode.Fast,Mode?.Fast,Mode["Fast"]]',ts)
  assert.equal(printed.code, 'var Mode = /* @__PURE__ */ ((Mode) => {\n  Mode[Mode["Fast"] = 7] = "Fast";\n  return Mode;\n})(Mode || {});\nresult = [7 /* Fast */, Mode?.Fast, 7 /* Fast */];\n')
  const local = compile('function f(){ const enum Local { Base=3 } return () => Local.Base } return f()()')
  assert.match(local,/=> 3 \/\* Base \*\//)
  assert.equal(Function(local)(),3)
})

test('enum aliases and partial constants retain names and evaluate the remainder once', () => {
  const source = 'let n=0; enum Count { Start=2, Twice=Start, Sum=Start+Count.Twice+(++n) } enum Copy { Value=Count.Start } return [n,Count.Sum,Copy.Value]'
  const code = compile(source)
  assert.match(code,/Count2\["Twice"\] = 2 \/\* Start \*\//)
  assert.match(code,/Count2\["Sum"\] = 4 \+ /)
  assert.match(code,/Copy2\["Value"\] = 2 \/\* Start \*\//)
  assert.deepEqual(Function(code)(),[1,5,2])
  assert.throws(()=>compile('enum X { A=1 B=2 }'), SyntaxError)
})

test('string enum lengths count UTF-16 units in read contexts only', async () => {
  const source = "enum Label { Text='a🪶b' } size=Label.Text.length"
  const printed = await printParsed(source,{...ts,minifySyntax:true})
  assert.equal(printed.code,'var Label = /* @__PURE__ */ ((Label) => (Label.Text = "a🪶b", Label))(Label || {});\nsize = 4;\n')
  assert.match(compile(source,{charset:'utf8'}),/size = "a🪶b" \/\* Text \*\/\.length/)
  for(const minify of [false,true]){
    assert.equal(run("enum L { A='🪶' } return L.A.length",{minify}),2)
    assert.equal(run("enum L { A='🪶' } L.A.length++; return L.A.length",{minify}),2)
    assert.throws(()=>run('"use strict"; enum L { A="q" } L.A.length=3',{minify}), TypeError)
  }
})

test('enum reads respect lexical bindings, mutating targets, computed values and aliases',()=>{
  for(const minify of [false,true]){
    const options={minify}
    assert.deepEqual(run('enum E { A=4 } function get(E){return E.A} return [E.A,get({A:8})]',options),[4,8])
    assert.deepEqual(run('enum E { A=4 } ({value:E.A}={value:6}); const before=E.A++; return [before,E.A]',options),[6,7])
    assert.equal(run('enum E { A=4 } for (E.A of [2,5]) {} return E.A',options),5)
    assert.equal(run('enum E { A=4 } delete E.A; return E.A',options),undefined)
    assert.equal(run('enum E { A=4 } const alias=E; alias.A=7; return E.A',options),7)
    assert.equal(run('enum E { A=4 } const alias=E.valueOf(); alias.A=8; return E.A',options),8)
    assert.equal(run('enum E { A=4 } with({E:{A:6}}) return E.A',options),6)
    assert.equal(run('enum E { A=4 } eval("E.A=9"); return E.A',options),9)
    assert.throws(()=>run('enum E { A=4 } return (function(){return E.A;var E})()',options),TypeError)
    assert.deepEqual(run('let n=0; enum E { X=++n, Y=++n } return [n,E.X,E.Y,E[1]]',options),[2,1,2,'X'])
    assert.deepEqual(run('enum E { X=-2, Y=2 } return [E.X ** 2,E.Y.toString(),E.X.toString()]',options),[4,'2','-2'])
  }
})

test('quoted enum keys cannot inject content into printed comments',()=>{
  const code=compile('enum E { "*/bad()/*"=8 } return E["*/bad()/*"]')
  assert.equal(Function(code)(),8)
  assert.doesNotMatch(code,/\/\* \*\/bad/)
})

test('legacy enum initializers use expression-position functions without changing lexical captures', () => {
  const code = compile('enum Size { Small=3 }', {target:'es5'})
  assert.equal(code, 'var Size = /* @__PURE__ */ function(Size2) {\n  Size2[Size2["Small"] = 3] = "Small";\n  return Size2;\n}(Size || {});\n')
  const legacy = compile('function load(n){enum Id { FromArg=arguments[0] } return Id.FromArg} return load(9)', {supported:{arrow:false}})
  assert.equal(Function(legacy)(),9)
})

test('a later enum owns the hoisted var of a merged namespace', () => {
  const source='namespace Shapes { export const first=2 } enum Shapes { A=6 } return [Shapes.first,Shapes.A]'
  const code=compile(source)
  assert.equal(code.match(/var Shapes\b/g)?.length,1)
  assert.deepEqual(Function(code)(),[2,6])
  assert.throws(()=>compile('namespace Shapes { export const first=2 } function Shapes(){}'),SyntaxError)
})
