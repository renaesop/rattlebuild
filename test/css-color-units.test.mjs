import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const min=(source,options)=>transformSync(source,{loader:'css',minify:true,...options}).code

test('modern HSL and HWB accept numbers on the 0 to 100 reference scale',()=>{
  assert.equal(min('a{color:hsl(120 100 50);background:hsl(.5turn 100% 50)}'),
    'a{color:#0f0;background:#0ff}\n')
  assert.equal(min('a{color:hwb(90deg 20 40);fill:hsla(0rad 100 50% / 20%)}'),
    'a{color:#693;fill:#f003}\n')
  assert.equal(min('a{color:hsl(200GRAD 100 50);stroke:hsl(120DEG 100% 50%)}'),
    'a{color:#0ff;stroke:#0f0}\n')
})

test('RGB and alpha are clamped at parsed-value time before exact byte conversion',()=>{
  assert.equal(min('a{color:rgb(300 -7 0 / 3);background:rgb(0 255 255 / -1)}'),
    'a{color:red;background:#0ff0}\n')
  assert.equal(min('a{color:rgba(0%,120%,-1%,20%);fill:hsl(0 -50% 100%)}'),
    'a{color:#0f03;fill:#fff}\n')
  assert.equal(min('a{color:hwb(0 0% 0% / 125%)}'),'a{color:red}\n')
})

test('legacy separators, missing components and precision-sensitive channels stay intact',()=>{
  for(const source of [
    'a{color:hsl(0,100,50)}','a{color:rgb(100%,0,0)}','a{color:hwb(0,0,0)}',
    'a{color:hsl(0 100 none)}','a{color:hsl(0 .5 50)}','a{color:hsl(0 100px 50)}',
    'a{color:rgba(10 20 30/.5)}','a{color:rgb(50% 0 0)}',
    'a{--brand:hsl(0 100 50);content:"rgb(300 -7 0)"}',
  ])assert.equal(min(source,{preserveCSSSemantics:true}),source+'\n')
})
