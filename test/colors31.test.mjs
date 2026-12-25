import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from '../index.mjs'

const legacy = (source, syntax = true) => transformSync(source, {
  loader: 'css', preserveCSSSemantics: true, minifyWhitespace: true, minifySyntax: syntax,
  supported: {hwb: false, 'modern-rgb-hsl': false, 'hex-rgba': false}
}).code

test('HWB keeps fractional sRGB percentages when the hue sector produces a repeating decimal', () => {
  for (const syntax of [false, true]) {
    // Five degrees is one twelfth of the first sector. Its green
    // channel is 50/12 percent, not 11/255.
    assert.equal(legacy('a{color:hwb(5 0% 50%);fill:hwb(10 25 20/.5)}', syntax),
      'a{color:rgb(50%,4.166666666667%,0%);fill:rgba(80%,34.166666666667%,25%,.5)}\n')
    assert.equal(legacy('a{color:hwb(-5deg 0 50);fill:hwb(0 50.0000001% 20%)}', syntax),
      'a{color:rgb(50%,0%,4.166666666667%);fill:rgb(80%,50.0000001%,50.0000001%)}\n')
    assert.equal(legacy('a{color:hwb(359970.000003 20% 40%);fill:hwb(0 1e-17% 20%)}', syntax),
      'a{color:rgb(60%,20%,39.999998%);fill:rgb(80%,.00000000000000001%,.00000000000000001%)}\n')
  }
})

test('normalized HWB gray preserves the white to total ratio and keeps exact bytes short', () => {
  // 80/(80+60) = 4/7. The second gray is exactly 8/17 = 120/255.
  const source='a{color:hwb(210 80% 60%);background:hwb(0 80% 90%)}'
  const expected='a{color:rgb(57.142857142857%,57.142857142857%,57.142857142857%);background:#787878}\n'
  assert.equal(legacy(source), expected)
  assert.equal(legacy(expected), expected)
})

test('converting radians to degrees preserves small angles and their signs', () => {
  assert.equal(legacy('a{color:hsl(1e-6rad 40% 50%);fill:hsl(-1e-8rad 50 50/.5)}'),
    'a{color:hsl(.0000572958,40%,50%);fill:hsla(-.000000572958,50%,50%,.5)}\n')
})

test('out-of-range HSL components do not bypass the legacy function and alpha syntax', () => {
  assert.equal(legacy('a{color:hsl(20,-10%,40%,.25);fill:hsla(40,20%,130%,40%)}'),
    'a{color:hsla(20,-10%,40%,.25);fill:hsla(40,20%,130%,.4)}\n')
  const invalid='a{color:hwb(0deg,10%,5%);fill:hwb(none 10% 20%);stroke:hsla(1,20,50%,25%)}'
  assert.equal(legacy(invalid), invalid+'\n')
})
