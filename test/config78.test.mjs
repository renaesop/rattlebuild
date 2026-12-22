import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'
const build=(files,options={})=>buildSync({entryPoints:['app.ts'],bundle:true,format:'esm',write:false,files,...options})
function fail(files){
  try{build(files)}catch(e){assert.ok(e.errors?.length);return e.errors[0]}
  assert.fail('expected strict mode error')
}

test('strict mode notes name the declaring setting across inheritance and overrides',()=>{
  const files={'app.ts':'with (obj) run()', 'tsconfig.json':'{"extends":"./base"}',
    'base.json':'{/*雪*/"compilerOptions":{"strict":true}}'}
  const a=fail(files)
  assert.equal(a.text,'With statements cannot be used in strict mode')
  assert.deepEqual(a.notes.map(n=>[n.text,n.location.file,n.location.column,n.location.length]),[
    ['TypeScript\'s "strict" setting was enabled here:','base.json',27,8],
  ])
  files['tsconfig.json']='{"extends":"./base","compilerOptions":{"alwaysStrict":false}}'
  // alwaysStrict governs the input script. The ESM output itself is
  // strict even when TypeScript does not inject a strict directive.
  assert.doesNotThrow(()=>build(files,{format:'cjs'}))
  const output=fail(files)
  assert.equal(output.text,'With statements cannot be used with the "esm" output format due to strict mode')
  assert.deepEqual(output.notes,[])
  files['tsconfig.json']='{"extends":"./base","compilerOptions":{"alwaysStrict":true}}'
  const b=fail(files)
  assert.equal(b.notes[0].text,'TypeScript\'s "alwaysStrict" setting was enabled here:')
  assert.equal(b.notes[0].location.file,'tsconfig.json')
  files['app.ts']='export {}; with (obj) run()'
  assert.equal(fail(files).notes[0].location.file,'app.ts')
})

test('path substitution and misplaced option warnings use source tokens from JSONC',()=>{
  const files={'app.ts':'run()', 'tsconfig.json':'{"extends":"./base","experimentalDecorators":true,"target":"es5"}',
    'base.json':'{"compilerOptions":{"paths":{"lib":["./good",\n"bad", "bad"]}}}'}
  const out=build(files)
  assert.equal(out.warnings.length,3)
  const options=out.warnings.find(m=>m.location?.file==='tsconfig.json')
  assert.equal(options.text,'Expected the "experimentalDecorators" option to be nested inside a "compilerOptions" object')
  assert.equal(options.location.column,20)
  assert.deepEqual(out.warnings.filter(m=>m.location?.file==='base.json').map(m=>[m.location.line,m.location.column,m.location.length]),[
    [2,0,5],[2,7,5],
  ])
  assert.equal(build(files,{logOverride:{'tsconfig.json':'silent'}}).warnings.length,0)
  assert.throws(()=>build(files,{logOverride:{'tsconfig.json':'error'}}),/compilerOptions/)
})

test('strict config preserves unrelated warnings and ordinary build diagnostics',()=>{
  const files={'app.ts':'const a=1; a++','tsconfig.json':'{"compilerOptions":{"strict":true}}'}
  assert.equal(build(files,{bundle:false}).warnings[0].id,'assign-to-constant')
  files['app.ts']='with (v) run()'
  assert.throws(()=>build(files,{bundle:false}),e=>{
    assert.equal(e.errors[0].notes[0].location.file,'tsconfig.json')
    return true
  })
})
