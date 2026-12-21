import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const print=async src=>(await printParsed(src,{minifySyntax:true})).code
function run(src,expected){
  for(const minifyWhitespace of [false,true]){
    const {code}=transformSync(src,{minifySyntax:true,minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('single-use properties keep the original key and evaluate values in order',async()=>{
  assert.equal(await print('function f(a){let x=a;return {x}}'),'function f(a) {\n  return { x: a };\n}\n')
  assert.equal(await print('function f(a,b){let x=a;return {x:b,y:x}}'),'function f(a, b) {\n  return { x: b, y: a };\n}\n')
  assert.equal(await print('function f(a){let x=a;return {m(){},x}}'),'function f(a) {\n  return { m() {\n  }, x: a };\n}\n')
  run('function f(a,b){let x=a;return {x,...b}}return f(1,{x:2})',{x:2})
  run('function f(a){let __proto__=a;return {__proto__}}var o=f(null);return [Object.hasOwn(o,"__proto__"),Object.getPrototypeOf(o)===Object.prototype]',[true,true])
  run('function f(a){let x=a;return {[a=2]:3,x}}return f(1)',{'2':3,x:1})
  run('function f(a){let x=a;return {...{get k(){a=5;return 9}},x}}return f(3)',{k:9,x:3})
  run('function f(a){let x=a;return {m(){return x},x}}return f(4).m()',4)
  run('function f(a){let x=a;return ({x}={x:7}),[x,a]}return f(4)',[7,4])
})

test('a detached function stays detached, but a following property supplies a receiver',async()=>{
  assert.equal(await print('function f(a){let x=a;(0,x)()}'),'function f(a) {\n  a();\n}\n')
  assert.equal(await print('function f(a){let x=a.m;(0,x)()}'),'function f(a) {\n  let x = a.m;\n  x();\n}\n')
  assert.equal(await print('function f(a){let x=a.m;x.k()}'),'function f(a) {\n  a.m.k();\n}\n')
  assert.equal(await print('function f(a){let x=a.m;x[key]()}'),'function f(a) {\n  a.m[key]();\n}\n')
  run('var n=0;function f(a){let x=a.m;(0,x)()}var o={m(){"use strict";n=this===void 0}};f(o);return n',true)
  run('var n=0;function f(a){let x=a.m;x.k()}var o={get m(){n++;return {k(){n+=this.k?2:0}}}};f(o);return n',3)
  run('function f(a){let x=a?.m;x.k()}try{f(null)}catch(e){return e.name}','TypeError')
  run('function f(a){let x=a.m;x.k(x)}var ok=false;f({m:{k(v){ok=v===this}}});return ok',true)
  run('function f(eval){let x=eval;return (0,x)("typeof x")}return f(eval)','undefined')
})

test('consecutive local aliases preserve computed key evaluation and abrupt completions',async()=>{
  assert.equal(await print('function f(){let x=read();let y=x[key];let z=y.n;throw z}'),'function f() {\n  throw read()[key].n;\n}\n')
  assert.equal(await print('function f(){const x=read(),y=x[key],z=y.n;return z}'),'function f() {\n  return read()[key].n;\n}\n')
  run('var s="";function g(){s+="a";return {get b(){s+="b";return {n:4}}}}function f(){let x=g(),y=x[key],z=y.n;return z}var key={toString(){s+="k";return "b"}};return [f(),s]',[4,'akb'])
  run('var s=0;function g(){s++;return null}function f(){let x=g();let y=x.k;return y}try{f()}catch(e){return [e.name,s]}',['TypeError',1])
  run('function f(a){let x=a,y=x[y];return y}try{f({})}catch(e){return e.name}','ReferenceError')
  run('function f(a){let x=a,y=x[x];return y}return f({toString(){return "k"},k:9})',9)
  run('function f(a){let x=a;let y=x;return y+y}return f(6)',12)
  run('function f(a){let x=a;let y=++x;return [x,y]}return f(3)',[4,4])
  assert.throws(()=>transformSync('function f(a){let x=a;let x=x.k;return x}',{minify:true}),SyntaxError)
})

test('a suspension can consume an alias directly but must not move ahead of its read',async()=>{
  assert.equal(await print('async function f(a){let x=a;await x}'),'async function f(a) {\n  await a;\n}\n')
  assert.equal(await print('function* f(a){let x=a;yield x}'),'function* f(a) {\n  yield a;\n}\n')
  run('function* f(a){let x=a;yield a=2;return x}var i=f(8);return [i.next().value,i.next().value]',[2,8])
})

test('adjacent bindings preserve update and copy timing',async()=>{
  assert.equal(await print('function f(a){let x=a;let y=x;return y+y}'),'function f(a) {\n  let y = a;\n  return y + y;\n}\n')
  assert.equal(await print('function f(){let x=0;let y=++x;return y}'),'function f() {\n  let x = 0;\n  return ++x;\n}\n')
  assert.equal(await print('function f(){let x=0;let y=x;return [x,y]}'),'function f() {\n  let x = 0;\n  return [x, x];\n}\n')
  assert.equal(await print('function f(){let x=0;let y=++x;return [x,y]}'),'function f() {\n  let x = 0, y = ++x;\n  return [x, y];\n}\n')
  run('function f(){let x=0;let y={valueOf(){x=1;return 1}};let z=x;return [y==1,z]}return f()',[true,0])
  run('function f(){let x=0;let y=x;return [++x,y]}return f()',[1,0])
  run('function f(){let x=0;let y=x;return [x,y]=[3,7]}return f()',[3,7])
  run('function f(){let x=0;let y=++x;return [x,y]}return f()',[1,1])
  run('var y=2;function f(){let x=y;let y=x;return [x,y]}try{f()}catch(e){return e.name}','ReferenceError')
  run('function f(){let x=y;let y=3;return x}try{f()}catch(e){return e.name}','ReferenceError')
})
