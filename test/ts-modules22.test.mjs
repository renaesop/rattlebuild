import test from 'node:test'
import assert from 'node:assert/strict'
import {build,transformSync,printParsed} from '../index.mjs'

const message='This syntax is not allowed in files with the ".mts" or ".cts" extension'
const parse=(source,ext='mts')=>transformSync(source,{loader:'default',sourcefile:'unit.'+ext})
function errors(source,ext='mts') {
  let e
  try {parse(source,ext)} catch(error) {e=error}
  assert.equal(e?.errors?.[0]?.location.file,'unit.'+ext,source)
  return e.errors.map(x=>[x.text,x.location.line,x.location.column,x.location.length])
}

test('only automatic .mts and .cts loader selection restricts angle assertions',()=>{
  for(const ext of ['mts','cts']) {
    assert.deepEqual(errors('const x = <Box>value',ext),[[message,1,10,1]])
    assert.deepEqual(errors('const fn = <T>(v:T)=>v',ext),[[message,1,11,1]])
    assert.equal(transformSync('const x = <Box>value',{sourcefile:'unit.'+ext,loader:'ts'}).code,'const x = value;\n')
    assert.equal(parse('const x = value as Box',ext).code,'const x = value;\n')
    assert.throws(()=>transformSync('const x = <Box>value',{sourcefile:'unit.'+ext}),/Unexpected/)
  }
  assert.equal(parse('const x = <Box>value','ts').code,'const x = value;\n')
})

test('prefix grammar leaves calls, comparisons and unambiguous arrow parameters intact',async()=>{
  for(const head of ['T,','T,U','T = number','T extends X','const T extends X','T /*comment*/,']) {
    assert.equal(parse('const f = <'+head+'>(x:T)=>x').code,'const f = (x) => x;\n')
  }
  assert.equal(parse('let x=read<T>();let b=x<y').code,'let x = read();\nlet b = x < y;\n')
  assert.equal(parse('const f=async <T>(x:T)=>x').code,'const f = async (x) => x;\n')
  assert.equal((await printParsed('(<T,>()=>{})',{loader:'ts'},{noAmbiguousLessThan:true})).code,'(() => {\n});\n')
  await assert.rejects(printParsed('(<T>x)',{loader:'ts'},{noAmbiguousLessThan:true}),e=>
    e.errors[0].location.file==='<stdin>' && e.errors[0].text===message)
})

test('angle diagnostics precede later lexical errors and stop at the earliest fatal type error',()=>{
  assert.deepEqual(errors('const π=<T>x;\n(<U>v)'),[[message,1,9,1],[message,2,1,1]])
  assert.deepEqual(errors('  <tag>v</tag>\n'),[[message,1,2,1],['Unterminated regular expression',1,14,0]])
  assert.deepEqual(errors('<tag extends></tag>'),[[message,1,0,1],['Unexpected ">"',1,12,1]])
  assert.deepEqual(errors('<tag extends={v}></tag>'),[[message,1,0,1],['Unexpected "="',1,12,1]])
  assert.deepEqual(errors('const re=/unterminated'),[['Unterminated regular expression',1,22,0]])
})

test('file loader overrides and virtual plugin results retain independent parser policies',async()=>{
  const options={entryPoints:['entry.mts'],files:{'entry.mts':'export const x=<T>value'},write:false}
  for (const bundle of [false,true]) {
    await assert.rejects(build({...options,bundle}),e=>e.errors?.[0]?.text===message)
    const result=await build({...options,bundle,loader:{'.mts':'ts'}})
    assert.match(result.outputFiles[0].text,/value/)
  }
  for(const loader of ['ts','default']) {
    const result=build({entryPoints:['entry.cts'],bundle:true,write:false,plugins:[{name:'fixture',setup(api){
      api.onResolve({filter:/.*/},a=>({path:a.path,namespace:'virtual'}))
      api.onLoad({filter:/.*/},()=>({contents:'export default <T>foo',loader}))
    }}]})
    if(loader==='default') await assert.rejects(result,e=>e.errors?.[0]?.text===message)
    else assert.match((await result).outputFiles[0].text,/foo/)
  }
})

test('executable TS declarations retain the original angle position',()=>{
  assert.deepEqual(errors('enum E { A };\nconst x = <T>e'),[[message,2,10,1]])
  assert.deepEqual(errors('namespace N { export const x = <T>e }'),[[message,1,31,1]])
  assert.deepEqual(errors('export = <T>e'),[[message,1,9,1]])
  assert.deepEqual(errors('enum E { A=<number>2 }'),[[message,1,11,1]])
})
