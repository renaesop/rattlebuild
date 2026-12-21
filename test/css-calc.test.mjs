import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform} from '../index.mjs'

const css=async (source, options={}) => (await transform(source,{loader:'css',minifySyntax:true,...options})).code

test('calc sums are typed and products are evaluated before sums', async () => {
  const input='x{width:calc(2px * 3 + 4px * 5);margin:calc(2 * 3px - 4 * 5px);opacity:calc(calc((2 + 1))/4)}'
  assert.equal(await css(input), 'x {\n  width: 26px;\n  margin: -14px;\n  opacity: .75;\n}\n')
  assert.equal(await css(input,{minifyWhitespace:true}), 'x{width:26px;margin:-14px;opacity:.75}\n')
  assert.equal(await css('a{padding:calc(2PX + 3px)}'), 'a {\n  padding: 5PX;\n}\n')
  assert.equal(await css('a{width:calc(1px + 2px)}',{minifySyntax:false,minifyWhitespace:true}),
    'a{width:calc(1px + 2px)}\n')
})

test('calc keeps unresolved units and preserves grouping on the right of subtraction or division', async () => {
  assert.equal(await css('x{width:calc(100% - 2rem);height:calc(20px + 0%);top:calc(1em + 2px)}'),
    'x {\n  width: calc(100% - 2rem);\n  height: calc(20px + 0%);\n  top: calc(1em + 2px);\n}\n')
  assert.equal(await css('x{width:calc(3 * (2px + 1em / 8));height:calc(80% - (2em - 4px))}'),
    'x {\n  width: calc(3 * (2px + .125em));\n  height: calc(80% - (2em - 4px));\n}\n')
  assert.equal(await css('x{width:calc(8px / (4 / 2));top:calc(8px / 4 / 2);left:calc(8px - (4px - 2px))}'),
    'x {\n  width: 4px;\n  top: 1px;\n  left: 6px;\n}\n')
  assert.equal(await css('x{width:calc(1px - 2em + 3px);margin:calc(1px - x + 2px)}'),
    'x {\n  width: calc(4px - 2em);\n  margin: calc(3px - x);\n}\n')
})

test('calc never rounds a quotient or erases exceptional arithmetic', async () => {
  assert.equal(await css('x{width:calc(100% / 8);height:calc(100% / 3);top:calc(100% / 1000000)}'),
    'x {\n  width: 12.5%;\n  height: calc(100% / 3);\n  top: calc(100% / 1000000);\n}\n')
  assert.equal(await css('x{width:calc(1px / 0);height:calc(0px / 0);top:calc(1px / NaN)}'),
    'x {\n  width: calc(1px / 0);\n  height: calc(0px / 0);\n  top: calc(1px / NaN);\n}\n')
  assert.equal(await css('x{left:calc(1px / infinity);top:calc(1px / -infinity);opacity:calc(infinity)}'),
    'x {\n  left: 0px;\n  top: -0px;\n  opacity: calc(infinity);\n}\n')
})

test('calc retains range checking and integer rounding in constrained contexts', async () => {
  assert.equal(await css('x{width:calc(5px - 10px);padding:calc(1em - 2em);margin:calc(1em - 2em)}'),
    'x {\n  width: calc(-5px);\n  padding: calc(-1em);\n  margin: -1em;\n}\n')
  assert.equal(await css('x{z-index:calc(5 / 2);order:calc(3 / 2);opacity:calc(1 / 2)}'),
    'x {\n  z-index: calc(2.5);\n  order: calc(1.5);\n  opacity: .5;\n}\n')
  assert.equal(await css('x{left:7px;left:calc(5 - 5);margin:calc(5px - 5px)}',{minifyWhitespace:true}),
    'x{left:7px;left:calc(0);margin:0px}\n')
  assert.equal(await css('x{stroke-width:calc(5 / 2);scroll-padding:calc(2px - 3px);outline:calc(2px - 3px) solid}',{minifyWhitespace:true}),
    'x{stroke-width:calc(2.5);scroll-padding:calc(-1px);outline:calc(-1px) solid}\n')
})

test('custom properties and variable substitution keep token and expression boundaries', async () => {
  const source='a{--ratio: calc(1 + 2);margin:calc(1px - var(--delta) + 2px);top:calc(env(safe-area-inset-top) + 3px)}'
  assert.equal(await css(source,{minifyWhitespace:true}),source+'\n')
  assert.equal(await css('a{width:var(--width,calc(1px + 2px));height:calc((2 + 3) * var(--scale))}'),
    'a {\n  width: var(--width, calc(1px + 2px));\n  height: calc((2 + 3) * var(--scale));\n}\n')
  assert.equal(await css('a{top:calc(1px + 2px)calc(3px + 4px)}'), 'a {\n  top: calc(1px + 2px)calc(3px + 4px);\n}\n')
  assert.equal(await css('a{\\2d -gap: calc(1px + 2px);margin:var(--gap)}',{minifyWhitespace:true}),
    'a{--gap: calc(1px + 2px);margin:var(--gap)}\n')
})

test('calc grammar requires whitespace around plus and minus and reports the original position',async () => {
  const input='a{width:calc(1px+ 2px);left:calc(1px + 2px)}'
  const result=await transform(input,{loader:'css',minify:true})
  assert.equal(result.code,'a{width:calc(1px+ 2px);left:3px}\n')
  assert.equal(result.warnings[0].location.column,16)
  assert.equal(result.warnings[0].text,'The "+" operator only works if there is whitespace on both sides')
  await assert.rejects(css('a{width:calc(2px + 3px]}'),SyntaxError)
  assert.equal(await css('@media (resolution >= calc(3x - 1x)){a{width:calc(1px*3)}}'),
    '@media (resolution >= 2x) {\n  a {\n    width: 3px;\n  }\n}\n')
})
