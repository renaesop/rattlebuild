import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printBundle,buildSync} from '../index.mjs'
import {compareBundle} from '../scripts/bundle-snapshots.mjs'

const options=source=>({files:{'/entry.js':source},entryPoints:['/entry.js'],absWorkingDir:'/',bundle:false,write:false,outfile:'/out.js',metafile:true})
test('the virtual linker distinguishes a format conversion from a pass-through request',()=>{
  const source='import v from "pkg"; export let n=v; export {n as alias}'
  const row={ID:'internal/bundler_tests/bundler_default_test.go/TestMode',Suite:'default',Name:'TestMode',Helper:'expectBundled',
    EntryPaths:['/entry.js'],Files:{'/entry.js':source},AbsWorkingDir:'',ExpectedScanLog:'',ExpectedCompileLog:'',
    Options:{Mode:'config.ModeConvertFormat',AbsOutputFile:'/out.js'},
    Expected:'---------- /out.js ----------\nimport v from "pkg";\nlet n = v;\n'}
  assert.equal(compareBundle(row,printBundle),undefined)
  assert.equal(buildSync(options(source)).outputFiles[0].text,'import v from "pkg";\nexport let n = v;\nexport { n as alias };\n')
  const result=printBundle(options(source),undefined,undefined,true)
  assert.equal(result.outputFiles[0].text,'import v from "pkg";\nlet n = v;\n')
  const meta=result.metafile.outputs['out.js']
  assert.deepEqual(meta.exports,['alias','n'])
  assert.deepEqual(meta.imports,[{path:'pkg',kind:'import-statement',external:true}])
  assert.equal(meta.bytes,32)
})

test('internal conversion preserves request order, ordinary strings and declarations',()=>{
  const source='export function f() {return "export default"} export class C {} export {x as y} from "dep";export default named()'
  const r=printBundle(options(source),undefined,undefined,true)
  assert.equal(r.outputFiles[0].text,'function f() {\n  return "export default";\n}\nclass C {\n}\nimport { x } from "dep";\nvar __rb_default = named();\n')
  assert.throws(()=>printBundle({...options(source),bundle:true},undefined,undefined,true),/Invalid format conversion/)
  assert.throws(()=>printBundle({...options(source),write:true},undefined,undefined,true),/read-only virtual/)
  assert.throws(()=>printBundle(options('export const = 1'),undefined,undefined,true))
})

test('default initializers still run once and keep lexical names distinct',()=>{
  const input='const __rb_default=5;export default read(__rb_default);write(__rb_default)'
  for (const minifyWhitespace of [true,false]){
    const r=printBundle({...options(input),minifyWhitespace},undefined,undefined,true)
    const calls=[]
    Function('read','write',r.outputFiles[0].text)(value=>{calls.push(value);return 6},value=>calls.push(value))
    assert.deepEqual(calls,[5,5])
  }
  const literal='let text="export default";'
  assert.equal(printBundle(options(literal),undefined,undefined,true).outputFiles[0].text,'let text = "export default";\n')
  assert.throws(()=>printBundle({...options(literal),bundle:undefined},undefined,undefined,true),/Invalid format conversion/)
})
