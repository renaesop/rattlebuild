import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync,printBundle} from '../index.mjs'

const supported={'arbitrary-module-namespace-names':false}
const options=(files,opts={})=>({files,entryPoints:['main.js'],bundle:true,format:'esm',write:false,supported,...opts})
function problems(fn) {
  try {fn()} catch(e) {assert.ok(e.errors?.length);return e}
  assert.fail('expected an unsupported module alias')
}

test('unsupported string names retain import and export roles at each alias token',()=>{
  const source='import {"not x" as x} from "dep";\nexport {"a b" as "x y","same space"} from "pkg";\nexport {x as "ok",x as "not y"}'
  const failure=problems(()=>transformSync(source,{supported}))
  assert.deepEqual(failure.errors.map(e=>e.text),[
    'Using the string "not x" as an import name is not supported in the configured target environment',
    'Using the string "a b" as an import name is not supported in the configured target environment',
    'Using the string "x y" as an export name is not supported in the configured target environment',
    'Using the string "same space" as an import name is not supported in the configured target environment',
    'Using the string "not y" as an export name is not supported in the configured target environment',
  ])
  assert.deepEqual(failure.errors.map(e=>[e.location?.line,e.location?.column]),[[1,8],[2,8],[2,17],[2,23],[3,23]])
  assert.doesNotThrow(()=>transformSync('import type {"bad name" as X} from "foo";export {x as "ok"};let x=1',{loader:'ts',supported}))
})

test('only names crossing the final ESM boundary require string name support',()=>{
  const files={'main.js':'import {"in side" as x} from "./value"; export {x as "out side"}',
    'value.js':'import {"opaque key" as y} from "vendor";export {y as "in side"}'}
  const opts=options(files,{external:['vendor']})
  const e=problems(()=>printBundle(opts))
  assert.equal(e.scanWarningCount,0)
  assert.deepEqual(e.errors.map(m=>[m.location?.file,m.location?.column,m.text]).sort(),[
    ['main.js',53,'Using the string "out side" as an export name is not supported in the configured target environment'],
    ['value.js',8,'Using the string "opaque key" as an import name is not supported in the configured target environment'],
  ])
  assert.doesNotThrow(()=>buildSync({...opts,format:'cjs'}))
  assert.doesNotThrow(()=>buildSync({...opts,supported:{'arbitrary-module-namespace-names':true}}))
  assert.doesNotThrow(()=>buildSync(options({'main.js':'import {"a b" as x} from "./other";send(x)',
    'other.js':'const x=1;export {x as "a b"}'})))
})

test('star exports cite the declaring module and omit ambiguous or shadowed names',()=>{
  const files={'main.js':'export * from "./mid";export * from "./other"',
    'mid.js':'export * from "./deep"',
    'deep.js':'let x=1;export {x as "visible key",x as "hidden key"}',
    'other.js':'let y=2;export {y as "hidden key"}'}
  const e=problems(()=>buildSync(options(files)))
  assert.deepEqual(e.errors.map(m=>[m.location?.file,m.location?.length,m.text]),[
    ['deep.js',13,'Using the string "visible key" as an export name is not supported in the configured target environment'],
  ])
})

test('JSX syntax hints use the calling API and preserve the original tag location',()=>{
  const opts=options({'main.js':'let el = <View/>'})
  const api=problems(()=>buildSync(opts))
  assert.equal(api.errors[0].location.column,9)
  assert.equal(api.errors[0].notes[0].text,
    'The esbuild loader for this file is currently set to "js" but it must be set to "jsx" to be able to parse JSX syntax. You can use "loader: { \'.js\': \'jsx\' }" to do that.')
  const internal=problems(()=>printBundle(opts))
  assert.equal(internal.scanWarningCount,null)
  assert.match(internal.errors[0].notes[0].text,/'Loader: map\[string\]api\.Loader\{"\.js": api\.LoaderJSX\}'/)
  assert.doesNotThrow(()=>buildSync({...opts,loader:{'.js':'jsx'}}))
})
