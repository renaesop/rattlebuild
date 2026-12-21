import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

const es5=(source,opts={})=>transformSync(source,{target:'es5',...opts}).code
const evaluate=(source,opts)=>Function(es5(source,opts))()

test('ES5 accepts existing accessors and ordinary names even when they resemble new keywords',()=>{
  assert.equal(es5('var x=1;'),'var x = 1;\n')
  const input='var o={get x(){return this.let},set x(v){this.let=v},const:1,class:2};o.x=39;return o.x+o.const+o.class'
  assert.equal(evaluate(input),42)
  assert.equal(es5('var x: number = 1',{loader:'ts'}),'var x = 1;\n')
})

test('ES5 arrows use lexical this and arguments across nested arrows, functions and directives',()=>{
  assert.equal(es5('x => x'),'(function(x) {\n  return x;\n});\n')
  assert.equal(es5('() => {}',{minifyWhitespace:true}),'(function(){});\n')
  const src=`
    function receiver(n){
      'use strict';
      var _this = 20, _arguments = 10;
      return () => x => [this.v, arguments[0], _this+_arguments+x, (function(){return this.y}).call({y:9})]
    }
    return receiver.call({v:3},4).call({v:13})(12)
  `
  for(const minifyWhitespace of [false,true]) {
    const code=es5(src,{minifyWhitespace})
    assert.doesNotMatch(code,/=>/)
    assert.deepEqual(Function(code)(),[3,4,42,9])
  }
})

test('ES5 templates coerce each substitution before evaluating the next one',()=>{
  assert.equal(es5('`a${b}c${d}`'),'"a".concat(b, "c").concat(d);\n')
  assert.equal(es5('`abc`'),'"abc";\n')
  const src='var a=[], x={toString:function(){a.push(1);return "x"}}; return [`a${x}${(a.push(2),"y")}`,a]'
  assert.deepEqual(evaluate(src),['axy',[1,2]])
  assert.throws(()=>evaluate('return `${Symbol()}`'),TypeError)
})

test('ES5 tagged templates cache frozen raw and cooked arrays without changing the receiver',()=>{
  const src='var prev;var obj={tag:function(t,x){var same=t===prev;prev=t;return [this===obj,same,t[0],t.raw[0],x,Object.isFrozen(t),Object.isFrozen(t.raw)]}};function f(n){return obj.tag`a\\n${n}`}f(1);return f(2)'
  const code=es5(src)
  assert.doesNotMatch(code,/`/)
  assert.deepEqual(Function(code)(),[true,true,'a\n','a\\n',2,true,true])
})

test('ES5 object shorthand, optional calls and object spread compose',()=>{
  assert.equal(es5('f({a,b})'),'f({ a: a, b: b });\n')
  const src='var x=40, a={x}, b={...a,y:2};return b?.x+b.y'
  const code=es5(src)
  assert.doesNotMatch(code,/=>|\b(?:let|const)\b|\.\.\.|\?\./)
  assert.equal(Function(code)(),42)
})

test('ES5 unsupported constructs report their actual syntax and preserve all errors',()=>{
  for(const [src,feature] of [
    ['function f(a=1){}','default arguments'],['f(...x)','rest arguments'],['[...x]','array spread'],
    ['for(var x of y);','for-of loops'],['({[x]:1})','object literal extensions'],['({f(){}})','object literal extensions'],
    ['var [x]=a','destructuring'],['let x = 1','let'],['const y=0','const'],
    ['class X {}','class syntax'],['async ()=>x','async functions'],['function* f(){}','generator functions'],
  ]) assert.throws(()=>es5(src),e=>e instanceof SyntaxError && e.errors[0].text==='Transforming '+feature+' to the configured target environment is not supported yet',src)
  assert.throws(()=>es5('let a=0; const b=1;'),e=>{
    assert.deepEqual(e.errors.map(x=>[x.location.column,x.location.length]),[[0,3],[9,5]])
    return true
  })
  assert.throws(()=>es5('0 ? ([]): 0 => 0 : 0',{loader:'ts'}),/destructuring/)
})

test('ES5 ASCII output uses surrogate pairs in strings and diagnoses unrepresentable bindings',()=>{
  const opts={charset:'ascii'}
  assert.equal(es5('x.𐀀',opts),'x["\\uD800\\uDC00"];\n')
  assert.equal(es5('"𐀀"',opts),'"\\uD800\\uDC00";\n')
  assert.throws(()=>es5('var 𐀀',opts),/cannot be escaped/)
  assert.equal(es5('var 𐀀',{charset:'utf8'}),'var 𐀀;\n')
})

test('ES5 module wrappers, powers and regular expressions avoid modern syntax',()=>{
  const code=es5('export var value=2**4',{format:'cjs'})
  assert.doesNotMatch(code,/\b(?:let|const)\b|=>|\*\*/)
  const fixture={exports:{}}
  Function('module',code)(fixture)
  assert.equal(fixture.exports.value,16)
  assert.doesNotMatch(es5('var m=1',{format:'iife'}),/=>/)
  assert.equal(es5('x = /./u'),'x = new RegExp(".", "u");\n')
})

test('ES5 shorthand __proto__ remains an own data property and spread reads proxy keys once',()=>{
  const code='var __proto__={x:1};var o={a:1,__proto__,b:2};return [o.__proto__.x,Object.getPrototypeOf(o)===Object.prototype,Object.keys(o)]'
  assert.deepEqual(evaluate(code),[1,true,['a','__proto__','b']])
  const spread='var n=0;var p=new Proxy({x:1},{ownKeys:function(){n++;return ["x"]}});return [{...p}.x,n]'
  assert.deepEqual(evaluate(spread),[1,1])
})

test('ES5 arrow parameter names and shorthand references retain their binding',()=>{
  assert.equal(evaluate('return (arguments=>arguments)(42)'),42)
  assert.equal(evaluate('return (arguments=>()=>arguments)(42)()'),42)
  assert.equal(evaluate('function f(x){return ()=>({arguments})}return f(42)().arguments[0]'),42)
})

test('synthetic default-export declarations can be emitted as ES5 without relaxing user declarations',()=>{
  const code=es5('export default 42',{format:'cjs'})
  assert.doesNotMatch(code,/\bconst\b|=>/)
  const module={exports:{}}
  Function('module',code)(module)
  assert.equal(module.exports.default,42)
  assert.throws(()=>es5('export const value=1',{format:'cjs'}),/Transforming const/)
})

test('a var named arguments in an arrow is local even when captured by a nested arrow',()=>{
  assert.equal(evaluate('function f(){return ()=>{var arguments=[42];return ()=>arguments[0]}}return f(3)()()'),42)
})

test('ES5 virtual bundles retain live getters even with shadowed builtins',()=>{
  const files={'entry.js':'import { n } from "./dep";var Object=2;export var answer=n+Object;export function inc(){answer++}',
    'dep.js':'export var n=40'}
  for(const format of ['cjs','iife']) {
    const opts={files,entryPoints:['entry.js'],format,target:'es5',write:false}
    if(format==='iife')opts.globalName='App'
    const code=buildSync(opts).outputFiles[0].text
    assert.doesNotMatch(code,/=>|\b(?:let|const)\b|get \[/)
    const api=Function('module',code+(format==='iife'?'return App':'return module.exports'))({})
    assert.equal(Object.getPrototypeOf(api),null)
    assert.equal(api.answer,42)
    api.inc()
    assert.equal(api.answer,43)
    assert.ok(Object.isFrozen(api))
  }
})

test('ES5 arrows share the mutable arguments binding across the enclosing function',()=>{
  for(const minifyWhitespace of [false,true]) {
    const opts={minifyWhitespace}
    assert.equal(evaluate('function f(){var read=()=>arguments;arguments=42;return read()}return f(1)',opts),42)
    assert.equal(evaluate('function f(){var put=()=>{arguments=7};put();return arguments}return f(1)',opts),7)
    assert.deepEqual(evaluate('function f(){var read=()=>arguments;var arguments=5;return [read(),++arguments,read()]}return f(1)',opts),[5,6,6])
    assert.deepEqual(evaluate('function f(){var read=()=>arguments;var first=read();arguments=42;return [first[0],read(),({arguments}).arguments]}return f(3)',opts),[3,42,42])
    assert.deepEqual(evaluate('function f(arguments){var read=()=>arguments;arguments++;return [read(),(function(){return arguments[0]})(9)]}return f(4)',opts),[5,9])
  }
})

test('ES5 arrows respect catch bindings and every declarator in a var statement',()=>{
  assert.equal(evaluate('function f(){try{throw 4}catch(arguments){return (()=>arguments)()}}return f(1)'),4)
  assert.equal(evaluate('try{throw 9}catch(arguments){return (()=>arguments)()}'),9)
  assert.deepEqual(evaluate('function f(){var outer=()=>arguments[0], inner;try{throw 4}catch(arguments){inner=()=>arguments;arguments++}return [outer(),inner()]}return f(8)'),[8,5])
  assert.equal(evaluate('function f(){return (()=>{try{throw 3}catch(arguments){return arguments}})()}return f(1)'),3)
  assert.deepEqual(evaluate('function f(){var a=()=>{var t,arguments=4;return arguments};return [a(),arguments[0]]}return f(1)'),[4,1])
  assert.equal(evaluate('function f(){return (()=>{var read=()=>arguments,arguments=3;return read()})()}return f(1)'),3)
  assert.deepEqual(evaluate('function f(){return (()=>{var t=(0,arguments[0]), obj={arguments:17};return [t,obj.arguments]})()}return f(4)'),[4,17])
})

test('ES5 captures reject dynamic arguments lookup instead of reading a stale snapshot',()=>{
  assert.throws(()=>es5('function f(){var read=()=>arguments;eval("arguments=7");return read()}'),/eval/)
  assert.throws(()=>es5('function f(o){with(o){return ()=>arguments}}'),/with/)
  assert.throws(()=>es5('return ()=>arguments'),/top-level arguments/)
})

test('ES5 arguments checks respect ordinary function boundaries',()=>{
  assert.equal(evaluate('function f(){var read=()=>arguments; function g(){eval("0")} return read()[0]}return f(9)'),9)
  assert.equal(evaluate('function f(){var read=()=>arguments;for(var i=0,arguments=8;i<2;i++)arguments++;return read()}return f(2)'),10)
  assert.throws(()=>es5('function f(){return (()=>{function arguments(){return 1}return arguments()})()}'),/function named arguments/)
})
