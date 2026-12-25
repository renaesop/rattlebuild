import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const legacy=(source,minifySyntax=true)=>transformSync(source,{
  loader:'css',preserveCSSSemantics:true, minifyWhitespace:true, minifySyntax,
  supported:{'modern-rgb-hsl':false,hwb:false,'hex-rgba':false},
}).code

test('modern HSL keeps fractional channels when converting to legacy HSLA',()=>{
  assert.equal(legacy('a{color:hsl(30 100% 50%/.5);background:hsl(30 100 50/50%)}'),
    'a{color:hsla(30,100%,50%,.5);background:hsla(30,100%,50%,.5)}\n')
  assert.equal(legacy('a{color:hsl(1deg 40% 50%/20%);fill:hsl(45 75 25/.123456789)}'),
    'a{color:hsla(1,40%,50%,.2);fill:hsla(45,75%,25%,.123456789)}\n')
  assert.equal(legacy('a{color:hsl(120 -30% 50%/50%)}'),'a{color:hsla(120,-30%,50%,.5)}\n')
  assert.equal(legacy('a{color:hsla(-.25turn 1e1% 35%/1e-2%)}'),'a{color:hsla(-90,10%,35%,.0001)}\n')
})

test('nonopaque alpha is not rounded to 100% by the legacy color conversion',()=>{
  for (const syntax of [false,true]) {
    assert.equal(legacy('a{color:hwb(0 20% 40%/99.99999999999999999%)}',syntax),
      'a{color:rgba(153,51,51,.9999999999999999999)}\n')
    assert.equal(legacy('a{color:hwb(0 20% 40%/.9999999999999999999)}',syntax),
      'a{color:rgba(153,51,51,.9999999999999999999)}\n')
  }
  assert.equal(legacy('a{color:hsl(0 100% 50%/99.99999999999999999%)}'),
    'a{color:hsla(0,100%,50%,.9999999999999999999)}\n')
})

test('HWB can use exact legacy RGB percentages instead of rounded bytes',()=>{
  for (const syntax of [false,true]) {
    assert.equal(legacy('a{color:hwb(30 10% 10%/25%);fill:hwb(0 50% 50%/50%)}',syntax),
      'a{color:rgba(90%,50%,10%,.25);fill:rgba(50%,50%,50%,.5)}\n')
    assert.equal(legacy('a{color:hwb(-.25turn 10% 30%);border-color:hwb(120 10 0)}',syntax),
      'a{color:rgb(40%,10%,70%);border-color:rgb(10%,100%,10%)}\n')
    assert.equal(legacy('a{color:hwb(0 75% 75%);stroke:hwb(90deg 0.125% 0.125%)}',syntax),
      'a{color:rgb(50%,50%,50%);stroke:rgb(50%,99.875%,.125%)}\n')
  }
})

test('preserve exact bytes and reject uncertain or malformed color components',()=>{
  assert.equal(legacy('a{color:hwb(0.75turn 20% 40% / 75%);fill:hsl(120 100% 50% / 20%)}'),
    'a{color:rgba(102,51,153,.75);fill:rgba(0,255,0,.2)}\n')
  for (const source of [
    'a{--c:hsl(30 100% 50%/.5);color:var(--c)}',
    'a{color:hsl(30,100,50,.5);fill:hwb(30,0%,10%)}',
    'a{color:hwb(none 10% 10%);background:hsl(from red h s l/.5)}',
    'a{color:hsl(var(--h) 50% 25%/50%);background:hwb(30 50% 50%/)}',
  ]) assert.equal(legacy(source),source+'\n')
})

test('a second compilation retains the exact legacy channels',()=>{
  const emitted='a{color:hsla(30,100%,50%,.5);background:rgba(90%,50%,10%,.25)}'
  assert.equal(legacy(emitted),emitted+'\n')
  const result=transformSync('a { color: hwb(0 50% 50%); outline-color: hsl(30 100% 50% / 50%); }',{
    loader:'css', preserveCSSSemantics:true, minifySyntax:true, supported:{hwb:false,'modern-rgb-hsl':false},
  })
  assert.equal(result.code,'a {\n  color: rgb(50%, 50%, 50%);\n  outline-color: hsla(30, 100%, 50%, .5);\n}\n')
  assert.deepEqual(result.warnings,[])
})
