import assert from 'node:assert/strict'
import {test} from 'node:test'
import {transformSync} from '../index.mjs'

const print=(input,options={})=>transformSync(input,options).code
const compact=input=>print(input,{minifyWhitespace:true})
const syntax=input=>print(input,{minifySyntax:true})

test('comma operator groups flatten only in a complete sequence context',()=>{
  assert.equal(print('(one(), two()), (three(), four())'),'one(), two(), three(), four();\n')
  assert.equal(print('(x = value), use(x)'),'x = value, use(x);\n')
  assert.equal(print('run((a,b), (c,d))'),'run((a, b), (c, d));\n')
  assert.equal(print('let x=(a,b), y=(c,d)'),'let x = (a, b), y = (c, d);\n')
  assert.equal(print('pick ? (a,b) : (c,d)'), 'pick ? (a, b) : (c, d);\n')
  assert.equal(print('x=(a,b), (c,d)+e'), 'x = (a, b), (c, d) + e;\n')
  for(const emit of [print,compact]){
    const body=emit('let seen=[];let o={f(){"use strict";seen.push(this===o)}};(seen.push(1),o.f()),(seen.push(2), (0,o.f)());return seen')
    assert.deepEqual(Function(body)(),[1,true,2,false])
    assert.deepEqual(Function(emit('let r=[];for((r.push("x" in {}),r.push(2)),r.push(3);false;);return r'))(),[false,2,3])
  }
})

test('postfix update binds more tightly than unary plus and minus',()=>{
  assert.equal(print('+(count--);-(obj.n++)'),'+count--;\n-obj.n++;\n')
  assert.equal(print('+(i + j--); -(i * j++)'),'+(i + j--);\n-(i * j++);\n')
  const body=compact('let n=4, reads=0;let arr=[5];return [+(n--),-(arr[reads++]++),n,reads,arr[0]]')
  assert.deepEqual(Function(body)(),[4,-5,3,1,6])
  assert.throws(()=>print('+(4++)'),SyntaxError)
})

test('compact token boundaries distinguish HTML comments and division from regexp delimiters',()=>{
  assert.equal(compact('limit < !--count'),'limit<! --count;\n')
  assert.equal(compact('limit < !found'),'limit<!found;\n')
  assert.equal(compact('/abc/ / /def/'),'/abc// /def/;\n')
  assert.equal(compact('input / /def/.source.length'),'input/ /def/.source.length;\n')
  assert.deepEqual(Function(compact('let i=1;return [0 < !--i,i, /x/ / /y/]'))(),[true,0,NaN])
  assert.equal(compact('i-- > value'),'i-- >value;\n')
})

test('simple arrow parameters and constant concise bodies permit elision in compact output',()=>{
  assert.equal(compact('(item)=>{return item}'),'item=>{return item};\n')
  assert.equal(compact('async (item)=>item'),'async item=>item;\n')
  assert.equal(compact('()=>({}+7)'),'()=>"[object Object]7";\n')
  assert.equal(compact('()=>({a:7})'),'()=>({a:7});\n')
  assert.equal(compact('(item=1)=>item'),'(item=1)=>item;\n')
  assert.equal(compact('(...items)=>items'),'(...items)=>items;\n')
  assert.deepEqual(Function(compact('const fn=({v})=>({v});return fn({v:8})'))(),{v:8})
})

test('a grouped folded power base must still be an UpdateExpression',()=>{
  assert.equal(print('(+7)**2;(!3)**2'),'7 ** 2;\nfalse ** 2;\n')
  assert.equal(print('(-7)**2;(!enabled)**2'),'(-7) ** 2;\n(!enabled) ** 2;\n')
  assert.throws(()=>print('-7 ** 2'),SyntaxError)
  assert.equal(Function(compact('return (!1)**2'))(),0)
})

test('binding and assignment shorthand retain aliases, lexical references, and prototype setters',()=>{
  assert.equal(print("let {first:first,'second':second,third:other}=entry"),'let { first, "second": second, third: other } = entry;\n')
  assert.equal(syntax("let {first:first,'second':second,third:other}=entry"),'let { first, second, third: other } = entry;\n')
  assert.equal(syntax("({first:first,'second':second}=entry)"),'({ first, second } = entry);\n')
  for(const emit of [print,syntax]){
    const body=emit("let count=0;const src={get x(){count++;return 4}};const {'x':x}=src;let y;({y:y}={y:x});const __proto__={n:3};const obj={'__proto__':__proto__};return [x,y,count,obj.n,Object.hasOwn(obj,'__proto__')]")
    assert.deepEqual(Function(body)(),[4,4,1,3,false])
    assert.equal(Function(emit("let k='entry',n=0;const {[k]:k2,other:other=++n}={entry:2};return k2+other+n"))(),4)
  }
})

test('switch label comments stay attached across empty and nonempty case clauses',()=>{
  assert.equal(print('switch(k){/* first */case 0:// fall through\ncase 1:go();/* last */ default:stop()}'),
    'switch (k) {\n  /* first */\n  case 0:\n  // fall through\n  case 1:\n    go();\n  /* last */\n  default:\n    stop();\n}\n')
  assert.equal(compact('switch(k){/* unused */case 1:break}'),'switch(k){case 1:break}\n')
})

test('immediately called function expressions remain grouped in assignments',()=>{
  const expected='let r = (function() {\n  return 7;\n})();\n'
  assert.equal(print('let r=function(){return 7}()'),expected)
  assert.equal(print('let r=(false||function(){return 7})()'),expected)
  assert.equal(print('let r=(true&&function(){return 7})()'),expected)
  assert.throws(Function(print('let r=(false&&function(){return 7})()')),TypeError)
  assert.equal(Function(print('let o={m(){"use strict";return this}};return (true&&o.m)()'))(),undefined)
  const body=print('let n=0;let f=((n++,true)&&function(){return ++n})();return [f,n]')
  assert.deepEqual(Function(body)(),[2,2])
})

test('the global undefined power base respects bindings and dynamic scope',()=>{
  assert.equal(print('undefined ** n'),'(void 0) ** n;\n')
  assert.equal(Function(print('function f(undefined){return undefined**2}return f(4)'))(),16)
  assert.equal(Function(print('function f(unde\\u0066ined){return undefined**2}return f(7)'))(),49)
  assert.equal(Function('o',print('with(o)return undefined**2'))({undefined:3}),9)
  assert.equal(Function(print('eval("var undefined = 6");return undefined**2'))(),36)
})

test('compact switch labels retain legal comments and ignore ordinary comments',()=>{
  const input='switch(x){/*! license */case 2:go();/* ordinary */default:stop()}'
  assert.equal(print(input,{minifyWhitespace:true,legalComments:'inline'}),
    'switch(x){/*! license */case 2:go();default:stop()}\n')
  // Removing a line comment must retain its line terminator.
  const result=transformSync('switch(x){//! notice\ncase 2:go();default:stop()}',{
    minifyWhitespace:true,legalComments:'external',
  })
  assert.equal(result.code,'switch(x){\ncase 2:go();default:stop()}\n')
  assert.equal(result.legalComments,'//! notice\n')
})
