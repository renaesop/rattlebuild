import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const css=(source,opts={})=>transformSync(source,{loader:'css',...opts})
test('CSS variable fallbacks distinguish omitted, empty and whitespace token lists',()=>{
  for(const minifySyntax of [false,true]){
    const options={minifyWhitespace:true,minifySyntax}
    assert.equal(css('a{x:var(--x);y:var(--x,);z:var(--x, )}',options).code,
      'a{x:var(--x);y:var(--x,);z:var(--x, )}\n')
    assert.equal(css('a{x:VAR( --x ,   red  );y:var(--y,/**/blue)}',options).code,
      'a{x:VAR( --x , red );y:var(--y,blue)}\n')
    assert.equal(css('a{x:var(--a, var(--b, rgb(1, 2, 3)) );y:rgb(1, 2, 3)}',options).code,
      'a{x:var(--a, var(--b, rgb(1, 2, 3)) );y:rgb(1,2,3)}\n')
  }
  assert.equal(css('a{x:var(--x,item);y:var(--x, a , b )}').code,
    'a {\n  x: var(--x,item);\n  y: var(--x, a , b );\n}\n')
})
test('unterminated var reports recovery while keeping the fallback token stream',()=>{
  const r=css('a{color:var(--tone, blue',{minify:true})
  assert.equal(r.code,'a{color:var(--tone, blue)}\n')
  assert.equal(r.warnings[0].text,'Expected ")" to go with "("')
  assert.throws(()=>css('a{color:var(--tone, blue]}'),SyntaxError)
})

test('a constant calculation can fill a var fallback without changing adjacent tokens',()=>{
  const compact={minify:true}
  const input='a{width:var(--x,calc(1px + 2px))}'
  assert.equal(css(input,compact).code,'a{width:var(--x, 3px )}\n')
  assert.equal(css(input,{minifyWhitespace:true}).code,input+'\n')
  assert.equal(css('a{width:var(--x,calc(1px - 2px))}',compact).code,
    'a{width:var(--x, calc(-1px) )}\n')
  assert.equal(css('a{--custom:var(--x,calc(1px + 2px))}',compact).code,
    'a{--custom:var(--x,calc(1px + 2px))}\n')
})
