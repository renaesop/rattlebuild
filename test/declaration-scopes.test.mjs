import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync, buildSync} from '../index.mjs'

function conflict(source, at, first, options={}) {
  assert.throws(()=>transformSync(source,options),error=>{
    assert.equal(error.errors.length,1)
    const [d]=error.errors
    assert.equal(d.text,'The symbol "x" has already been declared',source)
    assert.equal(d.notes.length,1)
    assert.equal(d.notes[0].text,'The symbol "x" was originally declared here:')
    assert.deepEqual([d.location.column,d.notes[0].location.column],[at,first],source)
    return true
  },source)
}
const valid=source=>assert.doesNotThrow(()=>transformSync(source),source)

test('var crosses only the blocks containing its declaration',()=>{
  conflict('let x; { var x }',13,4)
  conflict('{{var x} let x}',13,6)
  conflict('var x; class x {}',13,4)
  conflict('const {a:[x], b:x}=obj',16,10)
  conflict('let x; {var {a:x} = obj}',15,4,{minify:true})
  conflict('let \\u0078; let x',16,4)
  for(const src of ['{let x} var x','var x; {let x}', '{let x} {var x}',
    'const x=0; function f(){var x}', 'let x; class C{ static {var x} }',
    'var x; function x(){}', 'let x; (function x(){let x})']) valid(src)
})

test('parameters conflict with body lexical declarations only',()=>{
  conflict('function f(x){let x}',18,11)
  conflict('(x)=>{let x}',10,1)
  conflict('x=>{let x}',8,0)
  conflict('({f({a:x}){let x}})',15,7)
  conflict('class C{f(x){let x}}',17,10)
  conflict('function f(x:T){let x}',20,11,{loader:'ts'})
  for(const src of ['function f(x){var x}', 'function f(x){function x(){}}',
    'function f(x){ {let x} }', '(x=()=>{let x})=>{var x}',
    '(x=class{static{let x}})=>{var x}', 'function f(x,x){}']) valid(src)
})

test('catch patterns, loop heads, and switch clauses have distinct boundaries',()=>{
  conflict('try{}catch(x){let x}',18,11)
  conflict('try{}catch({x}){{var x}}',21,12)
  conflict('for(let x of a){var x}',20,8)
  conflict('switch(y){case 1:let x;break;default:var x}',41,21)
  for(const src of ['try{}catch(x){var x}', 'try{}catch({x}){{let x}}',
    'try{}catch(x){if(1)function x(){}}', 'for(let x of a){let x}',
    'for(let x of a){}var x', 'for(let x of a)for(let x of b){}']) valid(src)
})

test('ordinary sloppy block functions can repeat, async and generator declarations cannot',()=>{
  conflict('{function x(){} function* x(){}}',26,10)
  conflict('{async function x(){} function x(){}}',31,16)
  conflict('{function x(){} {var x}}',21,10)
  conflict('function x(){} var x;export {}',19,9)
  valid('{function x(){} function x(){}}')
  valid('function f(){function* x(){} function x(){}}')
  valid('"use strict"; function x(){} var x')
  valid('class A{static{function x(){}var x}}')
})

test('imports and resources count before tree shaking and substitution',()=>{
  conflict('import {y as x} from "a";let x',29,13)
  conflict('let x; using x=f()',13,4)
  conflict('let x; var x',11,4,{define:{x:'123'}})
  assert.throws(()=>buildSync({stdin:{contents:'let x; let x'},bundle:true,write:false}),/already been declared/)
  valid('import {x} from "a";{let x}')
  assert.doesNotThrow(()=>transformSync('import type {x} from "a";let x',{loader:'ts'}))
})

test('let is excluded from lexical bound names, including patterns',()=>{
  for (const src of ['let let=1','const let=1','for(let let of xs);','let {x:let}=o','const [let]=xs']){
    assert.throws(()=>transformSync(src),/Cannot use "let" as an identifier here/,src)
  }
  for(const src of ['var let=0','let {let:x}=obj','const x={let:1}','function f(let){}']) valid(src)
})
