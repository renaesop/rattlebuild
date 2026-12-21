import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform} from '../index.mjs'

const css = async (source, options = {}) =>
  (await transform(source, {loader:'css', minifySyntax:true, ...options})).code

test('CSS syntax minification and whitespace minification are independent', async () => {
  const source = 'a { color: #FF0000; background-color: white; }'
  assert.equal(await css(source), 'a {\n  color: red;\n  background-color: #fff;\n}\n')
  assert.equal(await css(source, {minifySyntax:false, minifyWhitespace:true}),
    'a{color:#FF0000;background-color:white}\n')
  assert.equal(await css(source, {minifyWhitespace:true}), 'a{color:red;background-color:#fff}\n')
  assert.equal((await transform(source, {loader:'css',minify:true})).code, 'a{color:red;background-color:#fff}\n')
})

test('colors preserve alpha precision, identifier meaning and fallback declarations', async () => {
  const source = '#AABBCC{color:#AABBCCFF;color:#AABBCCDD;color:#11223345;background:#FFC0CB;' +
    'border:1px solid turquoise;animation-name:white;fill:url(#AABBCC);--brand: #AABBCC;outline:var(--x, #FF0000)}'
  assert.equal(await css(source, {minifyWhitespace:true}),
    '#AABBCC{color:#abc;color:#abcd;color:#11223345;background:pink;' +
    'border:1px solid #40e0d0;animation-name:white;fill:url(#AABBCC);--brand: #AABBCC;outline:var(--x, #FF0000)}\n')
  assert.equal(await css('.card{color:#F00E!important;color:#FF00GG}'),
    '.card {\n  color: #f00e !important;\n  color: #FF00GG;\n}\n')
})

test('ordered transform lists keep the same axes and only shorten literal arguments', async () => {
  assert.equal(await css('a{transform:translate(0%, 8px) scale(100%,2) rotateZ(0deg) skewX(45deg)}'),
    'a {\n  transform: translateY(8px) scaleY(2) rotate(0) skew(45deg);\n}\n')
  assert.equal(await css('a{transform:scale(10%,0.1) translate3d(0px,0,2px) rotate3d(1,0,0,20deg)}',
    {minifyWhitespace:true}), 'a{transform:scale(.1) translateZ(2px) rotateX(20deg)}\n')
  assert.equal(await css('a{transform:translateX(var(--n)) scale(2,3,4) rotate(0px)}'),
    'a {\n  transform: translateX(var(--n)) scale(2, 3, 4) rotate(0px);\n}\n')
  assert.equal(await css('a{transform:matrix(2,0,0,3,0,0) matrix3d(1,0,0,0,0,1,0,0,0,0,2,0,0,0,0,1)}'),
    'a {\n  transform: scale(2, 3) scaleZ(2);\n}\n')
  assert.equal(await css('a{transform:matrix(1,0,0,1,1,2)}',{minifyWhitespace:true}),
    'a{transform:matrix(1,0,0,1,1,2)}\n')
})

test('time unit shifts are exact and confined to animation and transition durations', async () => {
  assert.equal(await css('a{animation:motion 120ms ease -.0012s;transition-duration:1000ms, 123ms}'),
    'a {\n  animation: motion .12s ease -1.2ms;\n  transition-duration: 1s, 123ms;\n}\n')
  assert.equal(await css('a{animation-delay:.000123456789s;--delay:120ms;content:"1000ms";width:1000ms}'),
    'a {\n  animation-delay: .123456789ms;\n  --delay:120ms;\n  content: "1000ms";\n  width: 1000ms;\n}\n')
})

test('box shorthand compaction retains slash axes, fallback order, and dynamic values', async () => {
  const input='a{margin:1px 2px 1px 2px;padding:0px 0 0px 0;border-radius:2px 3px 2px 3px/4px 4px 4px 4px}'
  assert.equal(await css(input), 'a {\n  margin: 1px 2px;\n  padding: 0;\n  border-radius: 2px 3px / 4px;\n}\n')
  assert.equal(await css(input,{minifyWhitespace:true}),'a{margin:1px 2px;padding:0;border-radius:2px 3px/4px}\n')
  const dynamic='a{margin:var(--a) var(--a);border-radius:1rem;border-radius:1vw;padding:auto auto}'
  assert.equal(await css(dynamic,{minifyWhitespace:true}),dynamic+'\n')
})

test('font names retain quoted keywords and significant spaces', async () => {
  assert.equal(await css('a{font-weight:bold;font-family:"Sample Face", "serif"}'),
    'a {\n  font-weight: 700;\n  font-family: Sample Face, "serif";\n}\n')
  assert.equal(await css('a{font-family:"Sample  Face", "inherit";font-weight:normal}'),
    'a {\n  font-family: "Sample  Face", "inherit";\n  font-weight: 400;\n}\n')
})

test('box shadows keep offsets, nonzero spread and uncertain var() arity', async () => {
  const source = 'x{box-shadow:0px 0px 0px 0px inset black,1px 0px 0px 2px yellow}'
  assert.equal(await css(source,{minifyWhitespace:true}), 'x{box-shadow:0 0 inset #000,1px 0 0 2px #ff0}\n')
  assert.equal(await css('x{box-shadow:0px 0px 0px var(--spread) black}'),
    'x {\n  box-shadow: 0 0 0 var(--spread) #000;\n}\n')
  assert.equal(await css('x{box-shadow:inset 0px 0px 0px 0px 0px magenta}'),
    'x {\n  box-shadow: inset 0 0 0 0 0 #f0f;\n}\n')
})

test('font shorthand preserves variable grammar, order and slash-separated line-height', async () => {
  assert.equal(await css('p { font: normal 1rem/1.2 "Sample Face", serif }'),
    'p {\n  font: 1rem/1.2 Sample Face, serif;\n}\n')
  assert.equal(await css('p{font:italic small-caps bold condensed 15px / 1.2 "Sample Face"}',{minifyWhitespace:true}),
    'p{font:italic small-caps 700 condensed 15px/1.2 Sample Face}\n')
  assert.equal(await css('p { font: normal var(--size) "Sample Face" }'),
    'p {\n  font: normal var(--size) "Sample Face";\n}\n')
  assert.equal(await css('p { font: normal 1rem var(--family), "Sample Face" }'),
    'p {\n  font: normal 1rem var(--family), "Sample Face";\n}\n')
})

test('keyframe selector aliases only change at step boundaries', async () => {
  assert.equal(await css('@keyframes from{from{opacity:0}50%{opacity:1}100%{opacity:0}}',{minifyWhitespace:true}),
    '@keyframes from{0%{opacity:0}50%{opacity:1}to{opacity:0}}\n')
  assert.equal(await css('from{height:100%}',{minifyWhitespace:true}), 'from{height:100%}\n')
})

test('minification preserves diagnostic byte positions and recovers after an error', async () => {
  await assert.rejects(css('a{color:white;transform:translate(1px, ]}'), SyntaxError)
  const input='a{color:white;width:calc(1+ 2)}'
  const result=await transform(input,{loader:'css',minify:true})
  assert.equal(result.code,'a{color:#fff;width:calc(1+ 2)}\n')
  assert.deepEqual(result.warnings.map(w=>w.text),['The "+" operator only works if there is whitespace on both sides'])
  assert.equal(result.warnings[0].location.column,26)
  assert.equal(result.warnings[0].location.lineText,input)
  assert.equal((await transform('a{color:white}',{loader:'css',minify:true,minifySyntax:false})).code,'a{color:white}\n')
  assert.equal((await transform('a{color:white}',{loader:'css',minify:true,minifyWhitespace:false})).code,
    'a {\n  color: #fff;\n}\n')
})
