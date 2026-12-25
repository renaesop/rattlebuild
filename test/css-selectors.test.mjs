import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const css=(src,options={})=>transformSync(src,{loader:'css',...options})
const compact={minifyWhitespace:true}
const min={minify:true}

test('An+B canonicalization preserves the sign and arbitrary integer precision',()=>{
  assert.equal(css('ul > li:nth-child( +001N - 03 ):nth-last-child(-001n- 004){}',compact).code,
    'ul>li:nth-child(n-3):nth-last-child(-n-4){}\n')
  assert.equal(css('a:nth-of-type(+02n + 001):nth-last-of-type(00012345678901234567890){}').code,
    'a:nth-of-type(2n+1):nth-last-of-type(12345678901234567890) {\n}\n')
  assert.equal(css('a:nth-child( 0n + 0 ){}',compact).code,'a:nth-child(0n+0){}\n')
})

test('nth-child of selector lists keep combinators and type selector boundaries',()=>{
  assert.equal(css('p:nth-child(2n of.tag+img, [data-visible]){}').code,
    'p:nth-child(2n of .tag + img, [data-visible]) {\n}\n')
  assert.equal(css('p:nth-child(2n of .tag + img, [data-visible]):nth-last-child(3 of a){}',compact).code,
    'p:nth-child(2n of.tag+img,[data-visible]):nth-last-child(3 of a){}\n')
  assert.equal(css('p:not(:nth-child(2n + 1 of .pick)):nth-last-child(even){color:red}',min).code,
    'p:not(:nth-child(odd of.pick)):nth-last-child(2n){color:red}\n')
  assert.equal(css('p:nth-of-type(0n-2):nth-last-of-type(-1n + 0){color:red}',min).code,
    'p:nth-of-type(-2):nth-last-of-type(-n){color:red}\n')
})

test('malformed An+B expressions stay invalid and identify the failing token',()=>{
  for(const [expr,message,col] of [
    ['1e2','Unexpected "1e2"',11],
    ['+ 2','Unexpected whitespace',12],
    ['-n-','Expected number but found ")"',14],
    ['2n of + .skip','Unexpected "+"',17],
    ['n of a,~b','Unexpected "~"',18],
  ]) {
    const src=':nth-child('+expr+'){}'
    const result=css(src,compact)
    assert.equal(result.code,src+'\n')
    assert.deepEqual(result.warnings.map(w=>[w.text,w.location.column]),[[message,col]])
  }
  const result=css(':nth-of-type(2n of .skip){}')
  assert.equal(result.warnings[0].text,'Expected ")" to go with "("')
  assert.equal(result.warnings[0].notes[0].location.column,12)
  // An escaped leading digit makes this an identifier.
  assert.equal(css(':nth-child(\\32 n){}',compact).warnings.length,1)
})

test('minifySyntax shortens literal decimal dimensions and preserves token boundaries',()=>{
  assert.equal(css('a{width:+0.10px;height:-.00%;opacity:.0300;max-width:0.120000000000000000001px}',min).code,
    'a{width:+.1px;height:-0%;opacity:.03;max-width:.120000000000000000001px}\n')
  const input='a{width:10px;width:0.;height:0.%;opacity:var(--x,0.10);--token:+0.00px;z-index:1.0}'
  assert.equal(css(input,{...min,preserveCSSSemantics:true}).code,input+'\n')
})
