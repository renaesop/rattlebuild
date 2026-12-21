import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('constructor parentheses distinguish a call of the result from invoking the constructor',()=>{
  for(const [input,pretty,compact] of [
    ['new C','new C();','new C;'],
    ['new async()','new async();','new async;'],
    ['new async().x','new async().x;','new async().x;'],
    ['new (C)','new C();','new C;'],
    ['new C() + 2','new C() + 2;','new C+2;'],
    ['new C() ** 2','new C() ** 2;','new C**2;'],
    ['(new C).field','new C().field;','new C().field;'],
    ['(new C)()','new C()();','new C()();'],
    ['new (pick())','new (pick())();','new(pick());'],
    ['new (pick().Item)','new (pick()).Item();','new(pick()).Item;'],
    ['new (pick()[key])','new (pick())[key]();','new(pick())[key];'],
    ['new (C || D)','new (C || D)();','new(C||D);'],
    ['new C().method()','new C().method();','new C().method();'],
  ]) {
    assert.equal(transformSync(input).code,pretty+'\n',input)
    assert.equal(transformSync(input,{minifyWhitespace:true}).code,compact+'\n',input)
  }
})

test('the constructor and computed key run in order and have the correct receivers',()=>{
  const source=[
    'const order=[];',
    'function C(){order.push("new");this.get=function(){return this instanceof C}}',
    'function pick(){order.push("pick");return {C}}',
    'function key(){order.push("key");return "C"}',
    'const value = (new (pick()[key()])).get();',
    'function factory(){return function(){return 42}}',
    'return [order,value,(new factory)()]',
  ].join('\n')
  for(const minify of [false,true]){
    const code=transformSync(source,{minify}).code
    assert.deepEqual(Function(code)(),[['pick','key','new'],true,42])
  }
  for(const expr of ['new new Maker()()', 'new (new Maker())()', '(new (new Maker())()).value']) {
    const source='function Maker(){return function Product(){this.value=23}} return '+expr
    for(const minify of [true,false]) {
      const once=transformSync(source,{minify}).code
      const twice=transformSync(once,{minify}).code
      for(const code of [once,twice]) {
        const result=Function(code)()
        assert.equal(expr.endsWith('.value')?result:result.value,23,code)
      }
    }
  }
  assert.equal(transformSync('new C',{preserveFormatting:true}).code,'new C')
  assert.throws(()=>transformSync('new C('),SyntaxError)
})
