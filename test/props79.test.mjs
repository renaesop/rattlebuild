import assert from 'node:assert/strict'
import test from 'node:test'
import {buildSync, transformSync} from '../index.mjs'

function evaluate(code) {
  let result
  Function('send', code)((...args) => { result = args })
  return result
}

for (const minifyWhitespace of [false, true]) {
  const options = {mangleProps: /_$/, minifyWhitespace}

  test('annotated keys follow property names in calls, brackets, and in expressions, compact=' + minifyWhitespace, () => {
    const {code} = transformSync(`
      const obj = {field_:7}
      send(obj.field_, obj[/* @__KEY__ */ "field_"], Reflect.get(obj, /* #__KEY__ */ \`field_\`),
        /* @__KEY__ */ "field_" in obj, "field_", /* __KEY__ */ "field_")
    `, options)
    assert.deepEqual(evaluate(code), [7, 7, 7, true, 'field_', 'field_'])
    if (minifyWhitespace) assert.doesNotMatch(code, /__KEY__/)
    else assert.match(code, /Reflect\.get\(obj, \/\* @__KEY__ \*\/ "a"\)/)
  })

  test('lowered public fields share names with references, compact=' + minifyWhitespace, () => {
    const {code} = transformSync(`
      class Box {field_=3; static count_=4}
      const box = new Box()
      send(box.field_, Box.count_, Object.keys(box), Object.keys(Box))
    `, {...options, target:'es2015', mangleCache:{field_:'x',count_:'y'}})
    assert.deepEqual(evaluate(code), [3, 4, ['x'], ['y']])
    if (minifyWhitespace) assert.doesNotMatch(code, /__KEY__/)
    else assert.match(code, /__publicField\(this, \/\* @__KEY__ \*\/ "x", 3\)/)
  })
}

test('reserved names, quoted and computed literal fields and ordinary strings keep their spelling', () => {
  const {code} = transformSync(`
    class Box {live_=1; "quoted_"=2; ["computed_"]=3; keep_=4}
    const box = new Box()
    send(box.live_, box["quoted_"], box["computed_"], box.keep_, /* #__KEY__ */ "keep_", "live_", Object.keys(box))
  `, {target:'es2015', mangleProps:/_$/, reserveProps:/^keep_/})
  assert.deepEqual(evaluate(code), [1,2,3,4,'keep_', 'live_', ['a','quoted_','computed_','keep_']])
  assert.doesNotMatch(transformSync('class Plain {x_=7}', {target:'es2015'}).code, /__KEY__/)
})

test('tagged and interpolated templates keep their data even with an annotation', () => {
  const {code} = transformSync(`
    const obj = {field_:3}
    function tag(parts) {return parts.raw[0]}
    send(tag /* @__KEY__ */ \`field_\`,obj.field_,/* #__KEY__ */ "field_",/* @__KEY__ */ \`field_\${1}\`)
  `, {mangleProps:/_$/})
  assert.deepEqual(evaluate(code), ['field_',3,'a','field_1'])
})

for (const bundle of [false, true]) {
  test('build keeps renamed key references aligned with the class declaration, bundle=' + bundle, () => {
    const body = 'class Box {field_=5}'
    const use = 'send(new Box().field_, /* @__KEY__ */ "field_", Object.keys(new Box()))'
    const {outputFiles} = buildSync({
      files: bundle ? {'box.js':'export '+body, 'main.js':'import {Box} from "./box.js";'+use}
        : {'main.js':body+';'+use},
      entryPoints:['main.js'], bundle, write:false, target:'es2015', mangleProps:/_$/, minifyWhitespace:true,
    })
    assert.deepEqual(evaluate(outputFiles[0].text), [5,'a',['a']])
    assert.doesNotMatch(outputFiles[0].text, /__KEY__/)
  })
}

test('constant folding waits until an annotated property has its final spelling',()=>{
  const input='const x={field_:9};let size=/* @__KEY__ */ "field_".length;'+
    'let first=/* @__KEY__ */ "field_"[0];'+
    'send(x.field_,/* @__KEY__ */ "field_"+"!",/* @__KEY__ */ "field_"==="field_",'+
    'size,first,`hello ${/* @__KEY__ */ "field_"}`, x["field_"])'
  for(const minifySyntax of [false,true]) for(const minifyWhitespace of [false,true]) {
    const options={mangleProps:/_$/,mangleCache:{field_:'z'},minifySyntax,minifyWhitespace}
    assert.deepEqual(evaluate(transformSync(input,options).code),[9,'z!',false,1,'z','hello z',undefined])
    assert.deepEqual(evaluate(transformSync(input,{...options,mangleQuoted:true}).code),[9,'z!',false,1,'z','hello z',9])
    const quoted='const obj={"field_":3};send(obj["field_"],Object.keys(obj))'
    assert.deepEqual(evaluate(transformSync(quoted,options).code),[3,['field_']])
  }
})
