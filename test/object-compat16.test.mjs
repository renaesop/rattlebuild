import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const print=(source,minifySyntax=true)=>transformSync(source,{minifySyntax}).code
function evaluate(source,expected){
  for(const minifySyntax of [false,true])for(const minifyWhitespace of [false,true]){
    const {code}=transformSync(source,{minifySyntax,minifyWhitespace})
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('computed method modifiers stay separate and computed prototype keys stay data',()=>{
  assert.equal(print("x={get ['name'](){}}",false),'x = { get ["name"]() {\n} };\n')
  assert.equal(print("x={async [name](){}}"),'x = { async [name]() {\n} };\n')
  assert.equal(print("x={set ['name'](v){}}"),'x = { set name(v) {\n} };\n')
  evaluate('const o={...{["__proto__"]:42}};return [o.__proto__,Object.getPrototypeOf(o)===Object.prototype]',[42,true])
  evaluate('const o={...{"__pr\\u006fto__":{x:1}, y:2}};return [o.x,o.y,Object.hasOwn(o,"__proto__")]',[undefined,2,false])
  assert.throws(()=>print('x={...{__proto__:null,__proto__:null}}'),SyntaxError)
})

test('copying ordinary data properties preserves key selection and value order',()=>{
  assert.equal(print('x={a,...{[key]:value,...rest,tail},b}'),'x = { a, [key]: value, ...rest, tail, b };\n')
  assert.equal(print('x={a,...{[key](){}},b}'),'x = { a, [key]() {\n}, b };\n')
  assert.equal(print('x={a,...{__proto__(){}},b}'),'x = { a, __proto__() {\n}, b };\n')
  assert.equal(print('x={a,...{b,},c}'),'x = { a, b, c };\n')
  evaluate(`
    const log=[], sym=Symbol(), key={toString(){log.push('key');return 'name'}};
    const src={get x(){log.push('get');return 3}};
    const o={z:0,...{[key]:(log.push('value'),2),...src,[sym]:4,z:5},tail:(log.push('tail'),6)};
    return [log,Object.keys(o),o.name,o.x,o[sym],o.z]
  `,[['key','value','get','tail'],['z','name','x','tail'],2,3,4,5])
  evaluate('let n=0;const x={a:1,...{...null,...{}},b:2,...{c:n++,...{}}};return [x,n]',[{a:1,b:2,c:0},1])
})

test('accessors run on the inner receiver and leave ordinary data properties',()=>{
  assert.equal(print('x={a,...{b,get c(){return n++},d},e}'),'x = { a, b, ...{ get c() {\n  return n++;\n}, d }, e };\n')
  assert.equal(print('x={a,...{b,__proto__:p,c},d}'),'x = { a, b, ...{ __proto__: p, c }, d };\n')
  evaluate('let n=0;const a=41;let o={...{a,get b(){n++;return this.a+1}}};return [o.b,o.b,n]',[42,42,1])
  evaluate('let n=0;const x={...{a:1,set b(v){n++}}};x.b=42;return [x.b,n]',[42,0])
  evaluate('let log=[];let a=0;const o={...{a,get b(){log.push("b")},get a(){log.push("a")}}};return log',['a','b'])
  evaluate('let x=42;const a={...{x,get y(){delete this.x;return this.x}}};return [a.x,a.y]',[42,undefined])
})

test('method home objects, receivers and new prototype setters remain observable',()=>{
  evaluate('const inherited={x:42};const o={__proto__:inherited,...{f(){return super.x}}};return o.f()',undefined)
  evaluate('const p={x:3};const o={...{__proto__:p,f(){return super.x}}};return [o.x,o.f()]',[undefined,3])
  evaluate('const o={x:42,...{f(){return this.x},__proto__(){return this.x}}};return [o.f(),o.__proto__()]',[42,42])
  evaluate('const m=function(){return this.x};return {x:42,m}?.m()',42)
})

test('literal member reads preserve prototype lookup, keys and optional continuations',()=>{
  assert.equal(print('x={__proto__:null}.missing'),'x = void 0;\n')
  assert.equal(print('x={__proto__:null}.__proto__'),'x = void 0;\n')
  assert.equal(print('x={y:42}?.["y"]'),'x = 42;\n')
  assert.equal(print('x={y:{z:42}}?.y.z'),'x = 42;\n')
  assert.equal(print('x={y:{z:42}}?.y?.z'),'x = { z: 42 }?.z;\n')
  assert.equal(print('x={y(){}}?.y()'),'x = { y() {\n} }.y();\n')
  assert.equal(print("x={['item']:value}.item;var value"),'x = value;\nvar value;\n')
  evaluate('const o={x:42};return {__proto__:o}.x',42)
  evaluate('return {["__proto__"]:null}.toString===Object.prototype.toString',true)
  evaluate('let n=0;return [{[n++]:2,x:n++}.x,n]',[1,2])
  evaluate('let n=0;const x={a:n++,get y(){return ++n}}?.y;return [x,n]',[2,2])
  evaluate('const x={y:function(){}}.y;return x.name','y')
  evaluate('let n=0;let k=0;const x={y:null}?.y?.[n++];return [x,n]',[undefined,0])
  evaluate('const o={a:2};return [delete {y:o}.y,o.a]',[true,2])
})

test('empty immediately-invoked arrows can be omitted only with inert arguments and parameters',()=>{
  assert.equal(print('x={a,...(()=>{})(),b}'),'x = { a, b };\n')
  assert.equal(print('x={a,...(()=>{})(),b}',false),'x = { a, .../* @__PURE__ */ (() => {\n})(), b };\n')
  evaluate('let n=0;let x={...(()=>{})(n++),...((x=n++)=>{})()};return [x,n]',[{},2])
  evaluate('let n=0;const o={...(()=>{n++;return {answer:42}})()};return [n,o.answer]',[1,42])
})

test('a pure call annotation covers the call itself, leaving effectful arguments intact',()=>{
  assert.equal(print('x={unused:/* @__PURE__ */ make(),item:42}.item'),'x = 42;\n')
  evaluate('let n=0;function make(){}const value={unused:/* @__PURE__ */ make(++n),item:42}.item;return [n,value]',[1,42])
  evaluate('let n=0;function make(){n++}const value={unused:make(),item:42}.item;return [n,value]',[1,42])
  evaluate('let n=0;function make(){return 1}const x={get make(){n++;return make}};const value={unused:/* @__PURE__ */ x.make(),item:42}.item;return [n,value]',[1,42])
})

test('a comma detaches tagged methods while a bare property call keeps its receiver',()=>{
  assert.equal(print('function tag(x){return (0,{x}.x)``}'),'function tag(x) {\n  return x``;\n}\n')
  evaluate('function x(){"use strict";return this===undefined}return [(0,{x}.x)``,{x}.x``]',[true,false])
})
