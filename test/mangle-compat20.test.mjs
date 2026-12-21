import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transform} from '../index.mjs'

const print=async source=>(await printParsed(source,{minifySyntax:true})).code
async function check(source,expected) {
  for(const minifyWhitespace of [false,true]) {
    const {code}=await transform(source,{minifySyntax:true,minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('single-use lexical initializers preserve the result of unary and binary expressions',async()=>{
  assert.equal(await print('function f(){const n=3;return n}'),'function f() {\n  return 3;\n}\n')
  assert.equal(await print('function f(){let n=3;return -n}'),'function f() {\n  return -3;\n}\n')
  assert.equal(await print('function f(a){let n=3;return a+n}'),'function f(a) {\n  return a + 3;\n}\n')
  assert.equal(await print('function f(a){let n=3;return n+a()}'),'function f(a) {\n  return 3 + a();\n}\n')
  assert.equal(await print('function f(){let n=12n;return `<${n}>`}'),'function f() {\n  return `<12>`;\n}\n')
  assert.match(await print('function f(){var n=3;return n}'),/var n = 3;/)
  await check('function f(){let n=0;return -n}return 1/f()',-Infinity)
  await check('function f(undefined){let n=undefined;return `v:${n}`}return f(4)','v:4')
})

test('parameter aliases cross only inert reads, without touching a getter or an iterator',async()=>{
  assert.equal(await print('function f(a,b){let v=a;return b?v:1}'),'function f(a, b) {\n  return b ? a : 1;\n}\n')
  assert.equal(await print('function f(a,b){const v=a;return b?.[v]}'),'function f(a, b) {\n  return b?.[a];\n}\n')
  assert.equal(await print('function f(a,b){const v=a;return b(...v)}'),'function f(a, b) {\n  return b(...a);\n}\n')
  await check('function f(a,b){let x=a;return [b(),x]}return f(3,()=>5)',[5,3])
  await check('function f(a,b){let x=a;return [b.value,x]}return f(7,{get value(){return 9}})',[9,7])
  await check('function f(a,b){let x=a;return [...b,x]}return f(5,[1,2])',[1,2,5])
  await check('function f(a,b){const v=a;return b?.[v]}return [f("key",{key:42}),f("key",null)]',[42,undefined])
})

test('effectful initializers always execute once and before later reads',async()=>{
  assert.equal(await print('function f(a){let x=get();return x+a}'),'function f(a) {\n  return get() + a;\n}\n')
  assert.equal(await print('function f(a){let x=get();return x&&a}'),'function f(a) {\n  return get() && a;\n}\n')
  await check('let n=0;function get(){return ++n} function f(a){let x=get();return a&&x}return [f(0),f(3),n]',[0,2,2])
  await check('let s="";function one(){s+="a";return 1} function two(){s+="b";return 2}function f(){let x=one();return two()+x}return [f(),s]',[3,'ab'])
  await check('let n=0;function get(){return ++n} function f(){let x=get();return x+x}return [f(),n]',[2,1])
  await check('let n=0;function get(){return ++n} function f(a){let x=get();return a?.(x)}return [f(null),n]',[undefined,1])
  await check('let n=0;function get(){throw 1}function f(){let x=get();return ++n+x}try{f()}catch(e){return [e,n]}',[1,0])
})

test('references, writes, scopes, direct eval and repeated evaluation stay intact',async()=>{
  await check('function f(a){let x=a.m;return x()}let o={m(){return this===o}};return f(o)',false)
  await check('function f(a){let x=a;return x()}let o={m(){return this===o}};return f(o.m)',false)
  await check('function f(a){let x=a;return delete x}return f(3)',false)
  await check('function f(){let x=2;return ++x}return f()',3)
  await check('function f(a){let x=a;return ()=>{let a=5;return x}}return f(7)()',7)
  await check('function f(){let x=4;return eval("x")}return f()',4)
  await check('let n=0;function get(){return ++n}function f(){let x=get();while(n<4)n+=x}f();return n',4)
  await check('function f(){let x=3;return {x}}return f()',{x:3})
  await check('let n=0;function f(){let x=1;return (n++,x)}return [f(),n]',[1,1])
})

test('an array or object on the left of an assignment is a write target',async()=>{
  await check('function f(a){let x=1;return [x]=a}return f([4])',[4])
  await check('function f(a){const x=a;return [x]=[4]}try{f(3)}catch(e){return e.name}','TypeError')
  await check('function f(a){const x=a;return {...x}={b:1}}try{f(3)}catch(e){return e.name}','TypeError')
})

test('inlining preserves indirect eval, dynamically observed names and shadowed parameters',async()=>{
  assert.match(await print("function f(eval){let v=eval;v('typeof v')}"),/let v = eval;/)
  await check("function f(eval){let v=eval;return v('typeof v')}return f(eval)",'undefined')
  await check("function f(x){let y=x;return eval('y')+y}return f(5)",10)
  await check('function f(undefined){let x=undefined;return x}return f(7)',7)
  await check('function f(arguments){let x=arguments;return x}return f(9)',9)
  await check('function f(a){let x=a();return typeof x}return f(()=>3)','number')
  await check('function f(a){let x=a();return x()}let o={m(){return this===o}};return f(()=>o.m)',false)
})
