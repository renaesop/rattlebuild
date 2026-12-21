import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync} from '../index.mjs'

const options=(source,files={},extra={})=>({entryPoints:['app.js'],write:false,bundle:true,format:'esm',
  files:{'app.js':source,...files},...extra})
const output=(...args)=>buildSync(options(...args)).outputFiles[0].text

test('hash slash imports support an exact root alongside wildcard and condition selection',()=>{
  const files={
    'package.json':'{"imports":{"#/":"./index.js","#/*":{"import":"./esm/*.js","require":"./cjs/*.js"}}}',
    'index.js':'record(1)','esm/a/b.js':'record(2)','cjs/a/b.js':'record(3)',
  }
  const events=[]
  Function('record',output('import "#/";import "#/a/b";require("#/a/b")',files))(x=>events.push(x))
  assert.deepEqual(events,[1,2,3])
  for(const name of ['#','#/../bad','#/%2e%2e/bad','#/a%2fb','#/node_modules/bad']) {
    assert.throws(()=>output('import "'+name+'"',{...files,'bad.js':'record(0)'}),/Could not resolve/)
  }
})

test('network URLs and unrecognized data media types remain external without filesystem lookup',()=>{
  const probes=[]
  const code=output('import "https://example.org/a";import "http://example.org/b";import "//example.org/c";import value from "data:custom/x,hi%2Byou";use(value)',{},
    {readFile(name){probes.push(name)}})
  assert.equal(code,'// app.js\nimport "https://example.org/a";\nimport "http://example.org/b";\nimport "//example.org/c";\nimport value from "data:custom/x,hi%2Byou";\nuse(value);\n')
  assert.deepEqual(probes.filter(x=>/example|custom/.test(x)),[])
})

test('data modules preserve plus characters, decode escapes once and share module identity',()=>{
  const js='data:text/javascript,record(1+2)'
  const code=output('import "'+js+'";import "data:text/javascript;charset=UTF-8;base64,cmVjb3JkKDQp";import "'+js+'";'+
    'import value from "data:application/json,%22%2525+%E2%9C%93%22";record(value)')
  const events=[]
  Function('record',code)(x=>events.push(x))
  assert.deepEqual(events,[3,4,'%25+✓'])
  assert.equal(output('import "'+js+'"'),'// <data:text/javascript,record(1+2)>\nrecord(1 + 2);\n')
  assert.equal(output('import "'+js+'"',{},{external:['data:*']}),'// app.js\nimport "data:text/javascript,record(1+2)";\n')
})

test('data modules cannot read absolute, relative, aliased or package imports without a resolver',()=>{
  for(const name of ['%2Fprivate.js','.%2Fprivate.js','pkg','alias']) {
    const reads=[]
    assert.throws(()=>output('import "data:text/javascript,import%20%27'+name+'%27"',{
      'private.js':'record(0)','node_modules/pkg/index.js':'record(0)',
    },{alias:{alias:'./private.js'},readFile(file){reads.push(file)}}),/data URL/)
    assert.deepEqual(reads.filter(file=>file.includes('private')||file.includes('pkg')),[])
  }
  for(const url of ['data:text/javascript,%zz','data:application/json;base64,?','data:text/javascript;base64,/w==']) {
    assert.throws(()=>output('import "'+url+'"'),/Invalid .*data URL/)
  }
})

test('plugins can handle the dataurl namespace before the built-in decoder',async()=>{
  const paths=[]
  const result=await build(options('import "data:text/javascript,%zz"',{},{plugins:[{name:'demo',setup(api){
    api.onLoad({filter:/^data:/,namespace:'dataurl'},args=>{
      paths.push(args.path)
      return {contents:'record(42)'}
    })
  }}]}))
  assert.deepEqual(paths,['data:text/javascript,%zz'])
  assert.equal(result.outputFiles[0].text,'// <data:text/javascript,%zz>\nrecord(42);\n')
})
