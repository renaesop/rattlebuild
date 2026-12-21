import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const printGradient=(source,options={})=>transformSync(source,{loader:'css',...options}).code

test('gradient lists lay out top-level stops without splitting nested color functions',()=>{
  assert.equal(printGradient('a{background-image:linear-gradient(yellow,35%,rgb(1,2,3))}'),
    'a {\n  background-image:\n    linear-gradient(\n      yellow,\n      35%,\n      rgb(1, 2, 3));\n}\n')
  assert.equal(printGradient('a{mask-image:conic-gradient(yellow,#11223344)}',{minify:true}),
    'a{mask-image:conic-gradient(#ff0,#1234)}\n')
})

test('same-color stops combine only with explicit positions and no intervening hint',()=>{
  assert.equal(printGradient('a{background:radial-gradient(red 10%,red 20%,25%,red 30%,black)}',{minify:true}),
    'a{background:radial-gradient(red 10% 20%,25%,red 30%,#000)}\n')
  assert.equal(printGradient('a{background:linear-gradient(red,red 20%,var(--end))}',{minify:true}),
    'a{background:linear-gradient(red,red 20%,var(--end))}\n')
})

test('older gradient targets expand double positions without duplicating substitutions',()=>{
  const options={supported:{'gradient-double-position':false},minifyWhitespace:true}
  assert.equal(printGradient('a{background:repeating-linear-gradient(red 10% 20%,blue)!important}',options),
    'a{background:repeating-linear-gradient(red 10%,red 20%,blue)!important}\n')
  assert.equal(printGradient('a{background:linear-gradient(yellow 0% 20%,red 45%,red 70%)}',{...options,minifySyntax:true}),
    'a{background:linear-gradient(#ff0 0%,#ff0 20%,red 45%,red 70%)}\n')
  const dynamic='a{--x:linear-gradient(red 0% 20%,blue);background:linear-gradient(var(--from) 0% 20%,blue)}'
  assert.equal(printGradient(dynamic,options),dynamic+'\n')
})

test('legacy sRGB interpolation is implicit only with legacy color stops',()=>{
  const options={supported:{'gradient-interpolation':false},minifyWhitespace:true}
  assert.equal(printGradient('a{background:linear-gradient(in srgb,red 5%,#0f0)}',options),
    'a{background:linear-gradient(#ff0000 5%,#00ff00)}\n')
  const modern='a{background:linear-gradient(in srgb,red,color(display-p3 1 0 0))}'
  assert.equal(printGradient(modern,options),modern+'\n')
})
