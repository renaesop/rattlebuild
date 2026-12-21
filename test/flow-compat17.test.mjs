import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(source,compact=false)=>transformSync(source,{minifySyntax:true,minifyWhitespace:compact}).code
const evaluate=(src,expected)=>{
  for(const compact of [false,true]){
    const code=print(src,compact)
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('unselected branches retain all var bindings without executing their initializers',()=>{
  assert.equal(print('if(1) read();else {var x=make()}'),'if (1) read();\nelse\n  var x;\n')
  assert.equal(print('if(1) read();else {var {name:key}=make()}'),'if (1) read();\nelse\n  var key;\n')
  assert.equal(print('if(1) read();else {var [key]=make()}'),'if (1) read();\nelse\n  var key;\n')
  assert.equal(print('if(1) read();else {var []=make()}'),'read();\n')
  assert.equal(print('if(1) read();else {var {}=make()}'),'read();\n')
  assert.equal(print('if(1){f();g()}else{var x;var y}'),'if (1)\n  f(), g();\nelse\n  var x, y;\n')
  evaluate('if(0){var a\nvar b=missing}return [a,b]',[undefined,undefined])
  assert.equal(print('if(1) read();else {for(;;){var item=missing}}'),'if (1) read();\nelse\n  for (; ; )\n    var item;\n')
  evaluate('let n=0;if(0){var a=++n,b=++n;var {x:c,[++n]:d}={}}else n++;return [a,b,c,d,n]',[undefined,undefined,undefined,undefined,1])
  evaluate('let n=0;if(1)n++;else {var {x:[a=++n,,...b],...c}=missing}return [a,b,c,n]',[undefined,undefined,undefined,1])
  evaluate('let n=0;if(0){var {}=missing}return n',0)
  evaluate('let n=0; if(1) n++; else {switch(++n){case 0:var item=++n}}return [n,item]',[1,undefined])
  assert.throws(()=>print('if(1) read();else {var {x}}'),SyntaxError)
})

test('trimming cannot cross a distinct declaration environment or change a catch binding',()=>{
  evaluate('var a=1;function f(){if(false){function nested(){var a=9}}return a}return f()',1)
  evaluate('var a=3;function f(){if(false){class A{static{var a}}}return a}return f()',3)
  evaluate('var a=4;function f(){if(false){var o={m(){var a=2}}}return [o,a]}return f()',[undefined,4])
  evaluate('let x=1;if(0){var y=missing}else{let x=42;y=x}return [x,y]',[1,42])
  evaluate('let result;try{throw 3}catch(e){if(false){var e=42}result=e}return [result,e]',[3,undefined])
  evaluate('if(0){var empty=missing} "use strict";return this===undefined',false)
})

test('unreachable siblings disappear only within their own statement list',()=>{
  assert.equal(print('return 42;try{return 1}catch{}'),'return 42;\n')
  assert.equal(print('if(x)return 1;else return 2;return 3'),'return x ? 1 : 2;\n')
  assert.equal(print('async function f(){if(true)return 1;try{const v=await load();return v}catch{ return 2 }return 3}'),'async function f() {\n  return 1;\n}\n')
  evaluate('function f(){return x;try{var x=1}catch{}}return f()',undefined)
  evaluate('function f(){return y;try{}catch{var y=1}}return f()',undefined)
  evaluate('let n=0;function f(){try{return 7;fail()}finally{n++}}return [f(),n]',[7,1])
  evaluate('function f(x){if(x)return 1;return 2}return [f(0),f(1)]',[2,1])
  evaluate('function f(x){switch(x){case 1:return 1;missing();case 2:return 2;default:return 3}}return [f(1),f(2),f(3)]',[1,2,3])
  evaluate('function f(){return g();function g(){return 42}}return f()',42)
  for(const compact of [false,true])assert.throws(Function(print('return x;let x=42',compact)),ReferenceError)
})

test('constant jumps retain their label and exit only the matching block',()=>{
  assert.equal(print('while(x){if(y){z();continue}}'),'for (; x; )\n  if (y) {\n    z();\n    continue;\n  }\n')
  assert.equal(print('while(x){if(1)continue;bad()}'),'for (; x; )\n  ;\n')
  assert.equal(print('done:{if(1)go();else{break done}}'),'go();\n')
  assert.equal(print('done:{if(0)go();else{break done}}'),'')
  assert.equal(print('loop:while(1)if(0)go();else{continue loop}'),'loop: for (; ; ) continue loop;\n')
  evaluate('let i=0;done:{if(0)fail();else{break done}i++}return i',0)
  evaluate('let i=0;outer:while(i++<3){if(1)continue outer;fail()}return i',4)
  evaluate('let n=0;outer:{while(n++<3){if(1)break outer;fail()}n++}return n',1)
  evaluate('let n=0;done:{if(0)fail();else{break done}var x=++n}return [n,x]',[0,undefined])
})

test('discarded conditional rewrites retain coercions and reference reads',()=>{
  assert.equal(print('f(b?+0:0)'),'f((b, 0));\n')
  assert.equal(print('(a,b)?c:d'),'a, b ? c : d;\n')
  assert.equal(print('a?-b:!b'),'a ? -b : b;\n')
  evaluate('let n=0;const o={get n(){return ++n}}; (o.n,o.n)?o.n:o.n;return n',3)
  evaluate('let n=0;const o={valueOf(){n++;return 2}};let x=true;x?-o:!o;return n',1)
  evaluate('let n=0;const obj={get x(){n++;return false}};return [obj.x?+0:0,n]',[0,1])
  evaluate('let x=false;return Object.is(x?+0:-0,-0)',true)
  for(const compact of [false,true])assert.throws(Function(print('let x=false;x?-a:!missing',compact)),ReferenceError)
})

test('unwrapping a loop preserves the boundary after shortened conditional arms',()=>{
  // Without a terminator the next call can become part of the skipped arm.
  evaluate('let n=0;while(false){if(0){var a}else{f()}}(function(){n++})();return n',1)
  evaluate('let n=0;while(n++<1){if(0){var a}else{n++}}return [n,a]',[3,undefined])
  evaluate('let n=0;while(n++<1){if(1){n++}else{var a}}return [n,a]',[3,undefined])
  evaluate('let n=0;while(n++<1){if(n){continue}else{break}}return n',2)
  evaluate('let n=0;outer:while(n++<3){if(n<2){continue outer}else{break outer}}return n',2)
  evaluate('let n=0;while(n++<2){if(n<2){continue}else{n++;n++}}return n',5)
  evaluate('function f(n){while(n){if(n)return function(){return n}}return ()=>42}return [f(1)(),f(0)()]',[1,42])
})
