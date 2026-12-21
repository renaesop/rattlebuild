import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const code = (source,minifySyntax=true,minifyWhitespace=false) =>
  transformSync(source,{minifySyntax,minifyWhitespace}).code

function evaluate(source,expected) {
  for (const syntax of [true,false]) for (const compact of [true,false]) {
    const output = code(source,syntax,compact)
    assert.deepEqual(Function(output)(),expected,output)
  }
}

test('numeric conversion only substitutes arguments with known types',()=>{
  assert.equal(code('out=Number()'),'out = 0;\n')
  assert.equal(code('out=Number(-37)'),'out = -37;\n')
  assert.equal(code('out=Number(undefined)'),'out = NaN;\n')
  assert.equal(code('out=Number(flag ? !a : !b)'),'out = +(flag ? !a : !b);\n')
  assert.equal(code('out=Number(value)'),'out = Number(value);\n')
  assert.equal(code('out=Number(4n)'),'out = Number(4n);\n')
  evaluate('return [Number(false), Number(true), Number(null), Number(-0), Number(2n)]',[0,1,0,-0,2])
  evaluate('let i=0;let y={get x(){i++;return true}};return [Number(y.x?!0:!1),i]',[1,1])
  evaluate("function f(_1,inf){return [Number(_1),Number(inf)]}return f('2','3')",[2,3])
  assert.throws(Function(code('return Number(Symbol())')),TypeError)
})

test('string and BigInt calls only lose identity conversions',()=>{
  assert.equal(code('out=String()'),'out = "";\n')
  assert.equal(code("out=String(ok?'ab':'cd')"),'out = ok ? "ab" : "cd";\n')
  assert.equal(code('out=BigInt(ok?2n:3n)'),'out = ok ? 2n : 3n;\n')
  assert.equal(code("out=BigInt('0')"),'out = BigInt("0");\n')
  evaluate("return [String(Symbol('a')),String('ok'),BigInt(4n)]",['Symbol(a)','ok',4n])
  evaluate("let i=0;return [String('a',++i), Number(2,++i),i]",['a',2,2])
  assert.throws(Function(code('return BigInt()')),TypeError)
  assert.throws(Function(code('return BigInt(0.5)')),RangeError)
})

test('shadowed names, new, member calls and declaration order remain observable',()=>{
  evaluate('function f(Number,String,BigInt){return [Number(true),String("s"),BigInt(1n)]} return f(()=>7,()=>8,()=>9)',[7,8,9])
  evaluate('function f(NaN,undefined){return [Number(undefined),NaN]}return f(1,2)',[2,1])
  evaluate('let obj={Number(){return 3}};return [obj.Number(false),typeof new Number(false),typeof new String("x")]',[3,'object','object'])
  evaluate('let o={Number(){return 5}};with(o){return Number(true)}',5)
  evaluate("return [Number(-2)**2,String(true?'a':'b').length]",[4,1])
  assert.throws(Function(code('return Number(false);let Number')),ReferenceError)
  assert.throws(Function(code('return new BigInt(1n)')),TypeError)
})

test('fresh arrays spread into arguments, constructors and array literals',()=>{
  assert.equal(code('out=fn(0,...[1,2],3)'),'out = fn(0, 1, 2, 3);\n')
  assert.equal(code('out=new C(0,...[],3)'),'out = new C(0, 3);\n')
  assert.equal(code('out=[0,...[,2,,],3]'),'out = [0, void 0, 2, void 0, 3];\n')
  assert.equal(code('out=fn(0,...[1,...xs,2],3)'),'out = fn(0, 1, ...xs, 2, 3);\n')
  evaluate('const a=[0,...[,2,,],3];return [a.length,1 in a,3 in a,...a]',[5,true,true,0,undefined,2,undefined,3])
  evaluate('function f(...args){return args}return [f(...[1,2,],3), f(...[]),[,,...[]].length]',[[1,2,3],[],2])
  evaluate('let a,b; [a,...[b]]=[1,2,3];return [a,b]',[1,2])
  evaluate('let a;for([...[a]] of [[2,3]]){}return a',2)
  evaluate('let list=[3];return [1,...[list][0],4]',[1,3,4])
  evaluate('let n=0;let x={get a(){return ++n}};return [x.a,...[x.a,x.a],x.a]',[1,2,3,4])
  assert.throws(Function(code('return [...[1,...2,3]]')),TypeError)
  assert.throws(Function(code('return [...[t]];let t')),ReferenceError)
  assert.match(code('function f(){Array.prototype[0]=42;return [...[,]]}'),/\.\.\.\[/)
})

test('the precedence of && under || does not alter the selected operand',()=>{
  for (const syntax of [true,false]) {
    assert.equal(code('return (x && y) || z',syntax),'return x && y || z;\n')
    assert.equal(code('return x || (y && z)',syntax),'return x || y && z;\n')
  }
  evaluate('let x=1,y=0;return [x||(y&&++x), (x||y)&&++x, x,y]',[1,2,2,0])
})

test('constant ternary arms may simplify a truth test without moving a call',()=>{
  assert.equal(code('function f(a,b){let v=a;return (b?1:2)?v:3}'),'function f(a, b) {\n  return a;\n}\n')
  assert.equal(code('function f(a,b){let v=a;return (b?1:y)?v:3}'),'function f(a, b) {\n  let v = a;\n  return b || y ? v : 3;\n}\n')
  evaluate('let i=0;function f(a,b){let v=a;return (b?++i:1)?v:5}return [f(7,false),f(8,true),i]',[7,8,1])
  assert.throws(Function(code('function f(a){let v=a;return (missing?1:2)?v:3}return f(1)')),ReferenceError)
})

test('substitution preserves tag receiver, template order and single reads',()=>{
  assert.equal(code('function f(a,b){let v=a;return b`x${v}`}'),'function f(a, b) {\n  return b`x${a}`;\n}\n')
  assert.equal(code('function f(a,b){let v=a;return `x${b}y${v}`}'),'function f(a, b) {\n  return `x${b}y${a}`;\n}\n')
  assert.equal(code('function f(o){let v=o.tag;return v`x`}'),'function f(o) {\n  return (0, o.tag)`x`;\n}\n')
  evaluate('let n=0;function f(a){let v=a.tag;return v`x${++n}`}return [f({get tag(){n++;return function(){ "use strict";return this===undefined}}}),n]',[true,2])
  evaluate('function f(a,b){let v=a;return `x${a=b}y${v}`}return f(1,2)','x2y1')
})
