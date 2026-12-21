import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function loadCJS(code) {
  const mod={exports:{}}
  Function('module',code)(mod)
  return mod.exports
}
const loadESM=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('text and JSON transforms without a format use CommonJS',()=>{
  const json=transformSync('{"n":[-0,1.5],"obj":{"x":"y"}}',{loader:'json'})
  assert.equal(json.code,'module.exports = { n: [-0, 1.5], obj: { x: "y" } };\n')
  assert.deepEqual(loadCJS(json.code),{n:[-0,1.5],obj:{x:'y'}})
  const text=transformSync('plain text',{loader:'text'})
  assert.equal(text.code,'module.exports = "plain text";\n')
  assert.equal(loadCJS(text.code),'plain text')
  const min=transformSync('{"n":1}',{loader:'json',minify:true})
  assert.equal(min.code,'module.exports={n:1};\n')
  assert.deepEqual(loadCJS(min.code),{n:1})
})

test('explicit ESM exports text and named JSON members',async()=>{
  const text=transformSync('text',{loader:'text',format:'esm'})
  assert.equal(text.code,'var stdin_default = "text";\nexport {\n  stdin_default as default\n};\n')
  assert.equal((await loadESM(text.code)).default,'text')
  const json=transformSync('{"item":{"n":7}}',{loader:'json',format:'esm'})
  assert.equal(json.code,'var item = { n: 7 };\nvar stdin_default = { item };\nexport {\n  stdin_default as default,\n  item\n};\n')
  const ns=await loadESM(json.code)
  assert.equal(ns.default.item,ns.item)
  assert.equal(ns.item.n,7)
})

test('JSON property spellings retain UTF-16 data, duplicates and prototype keys',async()=>{
  const input='{"__proto__":{"data":3},"n":-0,"x":1,"\\u0078":2,"default":1,"stdin_default":9,"\\uD835\\uDFCE":"digit","\\ud800":"surrogate"}'
  for(const minify of [false,true])for(const format of ['esm','cjs']){
    const {code,warnings}=transformSync(input,{loader:'json',minify,format})
    assert.equal(warnings.length,1)
    const value=format==='esm'?(await loadESM(code)).default:loadCJS(code)
    assert.equal(Object.getPrototypeOf(value),Object.prototype)
    assert.ok(Object.hasOwn(value,'__proto__'))
    assert.deepEqual(value.__proto__,{data:3})
    assert.ok(Object.is(value.n,-0))
    assert.equal(value.x,2)
    assert.equal(value.default,1)
    assert.equal(value.stdin_default,9)
    assert.equal(value['\u{1d7ce}'],'digit')
    assert.equal(value['\ud800'],'surrogate')
    assert.ok(!/[^\x00-\x7f]/.test(code))
  }
})

test('escaping does not alter text data or permit an inline script terminator',()=>{
  const input='</script>\n<!--\u2028\u0000"\\\u0001'
  const code=transformSync(input,{loader:'text'}).code
  assert.doesNotMatch(code,/<\/script|<!--/i)
  assert.equal(loadCJS(code),input)
  assert.throws(()=>transformSync('{"a": 1,}',{loader:'json'}),SyntaxError)
})

test('duplicate aliases choose the last value and keep default export names distinct',async()=>{
  const input='{"stdin_default":1,"stdin_default2":2,"x":"first","\\u0078":{"yes":true},"arguments":1,"constructor":false,"eval":"safe","default":3}'
  const {code,warnings}=transformSync(input,{loader:'json',format:'esm'})
  const ns=await loadESM(code)
  assert.equal(warnings.length,1)
  assert.deepEqual(ns.default,{stdin_default:1,stdin_default2:2,x:{yes:true},arguments:1,constructor:false,eval:'safe',default:3})
  assert.equal(ns.stdin_default,1)
  assert.equal(ns.stdin_default2,2)
  assert.equal(ns.default.x,ns.x)
})

test('JSON digits outside IdentifierStart are quoted and encodings round-trip',()=>{
  const input='{"\\uD835\\uDFCE":"y"}'
  assert.equal(transformSync(input,{loader:'json'}).code,'module.exports = { "\\u{1D7CE}": "y" };\n')
  const utf=transformSync('{"π":"é"}',{loader:'json',charset:'utf8'}).code
  assert.equal(utf,'module.exports = { π: "é" };\n')
  assert.deepEqual(loadCJS(utf),{π:'é'})
  for(const format of ['iife','esm','cjs']){
    const {code}=transformSync('</script><!--',{loader:'text',format})
    assert.doesNotMatch(code,/<\/script|<!--/i)
  }
})
