import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code

test('HSL and HWB only become hex colors when the authored channels are exact bytes',()=>{
  for(const input of [
    'a{color:hsl(.0000000000001 100% 50%)}',
    'a{color:hsl(359.999999999999deg 100% 50%)}',
    'a{color:hsl(0 99.999999999999% 50%)}',
    'a{color:hsl(0 100% 49.999999999999%)}',
    'a{color:hwb(0 0.0000000000001% 0%)}',
    'a{color:hwb(0 40% 80.000000000001%)}',
    'a{color:hsl(1e-25turn 100% 50%)}',
    'a{color:hsl(1e-25rad 100% 50%)}',
    'a{color:hsl(0 100% 50%/0.5)}',
    'a{color:hwb(0 20% 40%/50%)}',
    'a{color:rgba(255 0 0/99.999999999999999999%)}',
    'a{color:hsl(30 100% 50%)}',
    'a{color:hwb(1 50% 50%)}',
  ]) assert.equal(min(input,{preserveCSSSemantics:true}),input+'\n')
})

test('lossless hue conversion handles the six sectors, negative turns and normalized grays',()=>{
  assert.equal(min('a{border-color:hsl(0 100% 50%) hsl(60deg 100% 50%) hsl(120 100 50) hsl(200grad 100% 50%)}'),
    'a{border-color:red #ff0 #0f0 #0ff}\n')
  assert.equal(min('a{color:hsl(-120 100 50);background:hsl(660 100% 50%);fill:hsl(-.5turn 100 50/.2)}'),
    'a{color:#00f;background:#f0f;fill:#0ff3}\n')
  assert.equal(min('a{color:hwb(0 40% 80%);background:hwb(1 80% 40%);fill:hwb(-270deg 20% 40%)}'),
    'a{color:#555;background:#aaa;fill:#693}\n')
  assert.equal(min('a{color:hsl(0 -20% 20%);fill:hsl(0rad 100 50%/20%);stroke:hsl(0 100% 40%)}'),
    'a{color:#333;fill:#f003;stroke:#c00}\n')
})

test('fractional middle channels, invalid hue units and opaque custom data are preserved',()=>{
  for(const input of [
    'a{color:hwb(60.000001deg 20% 40%)}',
    'a{color:hsl(30px 100% 50%)}',
    'a{color:hsl(0,100,50)}',
    'a{color:hwb(0,20%,40%)}',
    'a{--color:hsl(0 100% 50%);color:var(--color)}',
    'a{color:hsl(none 0 100)}',
    'a{color:hsl(calc(var(--hue)) 100% 50%)}',
  ]) assert.equal(min(input,{preserveCSSSemantics:true}),input+'\n')
})
