import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function rejects(input,text,at) {
  assert.throws(()=>Function(input),SyntaxError)
  assert.throws(()=>transformSync(input),error=>{
    assert.equal(error.errors[0].text,text,input)
    assert.equal(error.errors[0].location.column,at,input)
    return true
  })
}

test('unlabelled jumps require a loop or, for break, a switch',()=>{
  for(const jump of ['break','continue']){
    for(const begin of ['', 'out: { ', 'while (x) { function f() { ', 'for (;;) { (() => { ', 'while (x) { class C { static { ']){
      const input=begin+jump+';'+(begin.includes('=>')?'})(); }':'}'.repeat(begin.split('{').length-1))
      rejects(input,'Cannot use "'+jump+'" here:',begin.length)
    }
  }
  rejects('switch(x){case 0: continue}', 'Cannot use "continue" here:',18)
  assert.doesNotThrow(()=>transformSync('for (;;) switch(x){case 0: break;default: continue}'))
})

test('named jumps cannot escape function or static block boundaries',()=>{
  for(const body of ['function f(){ @ }','(()=>{ @ })()', '({method(){ @ }})', 'class C { static { @ } }']){
    for(const jump of ['break','continue']){
      const input='outer: while (x){ '+body.replace('@',jump+' outer;')+' }'
      rejects(input,'There is no containing label named "outer"',input.lastIndexOf('outer'))
    }
  }
  rejects('x: switch (1) { case 1: continue x }','Cannot continue to label "x"',33)
  rejects('x: { while(1) continue x }','Cannot continue to label "x"',23)
  rejects('while(x) break missing','There is no containing label named "missing"',15)
})

test('duplicate labels refer to the enclosing label, names can be reused after exit',()=>{
  assert.throws(()=>transformSync('top: { inner: top: ; }'),error=>{
    const [d]=error.errors
    assert.equal(d.text,'Duplicate label "top"')
    assert.equal(d.location.column,14)
    assert.equal(d.notes[0].text,'The original label "top" is here:')
    assert.equal(d.notes[0].location.column,0)
    return true
  })
  for(const input of ['top: ; top: ;', 'top: { function f(){ top: break top } }',
    'top: { class C { static { top: break top } } }', 'top: (()=>{ top: break top })()']){
    assert.doesNotThrow(()=>Function(transformSync(input).code))
  }
})

test('a chain of labels targets one loop, including across a nested switch',()=>{
  const input='let sum=0; top: inner: for(let i=0;i<5;i++){switch(i){case 1:continue top;case 2:continue inner;case 4:break top;} sum+=i} return sum'
  for(const minifySyntax of [false,true]){
    assert.equal(Function(transformSync(input,{minifySyntax}).code)(),3)
    assert.equal(Function(transformSync('let x=0; outer: { x=1;break outer; x=2 } return x',{minifySyntax}).code)(),1)
  }
})
