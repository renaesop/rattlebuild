import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,build,context,printBundle} from '../index.mjs'

const pkg={
  'node_modules/counter/package.json':'{"module":"esm.js","main":"main.js"}',
  'node_modules/counter/esm.js':'track("esm");export default {value:1}',
  'node_modules/counter/main.js':'track("main");module.exports={value:2}',
}
const opts=(files,extra)=>({bundle:true,write:false,format:'esm',entryPoints:['app.js'],files:{...pkg,...files},...extra})
const execute=code=>{
  const events=[]
  Function('track',code)(v=>events.push(v))
  return events
}
const run=(files,extra)=>execute(buildSync(opts(files,extra)).outputFiles[0].text)
const mixed='import value from "counter";const other=require("counter");value.value++;track([value===other,other.value])'

test('default browser resolution unifies import and require without changing import-only builds',()=>{
  for(const minify of [false,true])for(const metafile of [false,true]){
    const settings={minify,metafile}
    assert.deepEqual(run({'app.js':mixed},settings),['main',[true,3]])
    assert.deepEqual(run({'app.js':'import value from "counter";track(value.value)'},settings),['esm',1])
    assert.deepEqual(run({'app.js':'const a=require("counter");track(a.value)'},settings),['main',2])
  }
  assert.equal(printBundle(opts({'app.js':'import counter from "counter";track(counter,require("counter"))',
    'node_modules/counter/main.js':'module.exports=2'})).outputFiles[0].text,
    '// node_modules/counter/main.js\nvar require_main = __commonJS({\n  "node_modules/counter/main.js"(exports, module) {\n    module.exports = 2;\n  }\n});\n\n// app.js\nvar import_counter = __toESM(require_main());\ntrack(import_counter.default, require_main());\n')
})

test('an implicit index or remapped main is selected across files in either discovery order',()=>{
  const files={'node_modules/counter/package.json':'{"module":"esm.js"}',
    'node_modules/counter/index.js':'track("index");module.exports={value:4}',
    'a.js':'import v from "counter";track(v.value)',
    'b.js':'track(require("counter").value)'}
  for(const app of ['import "./a";import "./b"','import "./b";import "./a"']){
    assert.deepEqual(run({...files,'app.js':app}),['index',4,4])
    assert.deepEqual(run({...files,'app.js':app,
      'node_modules/counter/package.json':'{"module":"esm.js","main":"main.js","browser":{"./esm.js":"./browser.js","./main.js":"./web.js"}}',
      'node_modules/counter/browser.js':'track("browser");export default {value:1}',
      'node_modules/counter/web.js':'track("web");module.exports={value:6}'}),['web',6,6])
  }
  assert.deepEqual(run({...files,'app.js':'track(require("counter").value)'}),['index',4])
})

test('multiple entries and their metadata agree on the selected file before the first entry links',()=>{
  const result=buildSync(opts({'a.js':'import v from "counter";track(v.value)','b.js':'track(require("counter").value)'},
    {entryPoints:['a.js','b.js'],outdir:'out',metafile:true}))
  assert.deepEqual(result.outputFiles.map(file=>execute(file.text)),[['main',2],['main',2]])
  assert.equal(result.metafile.inputs['a.js'].imports[0].path,'node_modules/counter/main.js')
  assert.equal(result.metafile.inputs['b.js'].imports[0].path,'node_modules/counter/main.js')
  assert.ok(!Object.hasOwn(result.metafile.outputs['out/a.js'].inputs,'node_modules/counter/esm.js'))
})

test('mainFields, conditional exports, explicit paths, suffixes and distinct package roots are independent',()=>{
  assert.deepEqual(run({'app.js':'import v from "counter";track([v.value,require("counter").default===v])'},
    {mainFields:['module','main']}),['esm',[1,true]])
  assert.deepEqual(run({'app.js':mixed,
    'node_modules/counter/package.json':'{"exports":{"import":"./esm.js","require":"./main.js"}}'}),['esm','main',[false,2]])
  assert.deepEqual(run({'app.js':'import v from "./node_modules/counter/esm.js";track([v.value,require("counter").value])'}),['esm','main',[1,2]])
  assert.deepEqual(run({'app.js':'import v from "counter?left";track([v.value,require("counter?right").value])'}),['esm','main',[1,2]])
  assert.deepEqual(run({'app.js':'import v from "counter";import "./nested/a";track(v.value)',
    'nested/a.js':'track(require("counter").value)','nested/node_modules/counter/index.js':'module.exports={value:8}'}),['esm',8,1])
})

test('rebuild drops stale fallback edges and plugin overrides stay separate',async()=>{
  let source=mixed
  const ctx=await context(opts({'app.js':''},{plugins:[{name:'source',setup(b){
    b.onLoad({filter:/app\.js$/},()=>({contents:source,resolveDir:'/'}))
  }}]}))
  try{
    assert.deepEqual(execute((await ctx.rebuild()).outputFiles[0].text),['main',[true,3]])
    source='import v from "counter";track(v.value)'
    assert.deepEqual(execute((await ctx.rebuild()).outputFiles[0].text),['esm',1])
  }finally{await ctx.dispose()}
  const result=await build(opts({'app.js':mixed},{plugins:[{name:'custom',setup(b){
    b.onResolve({filter:/^counter$/},a=>a.kind==='require-call'?{path:'counter',namespace:'custom'}:undefined)
    b.onLoad({filter:/.*/,namespace:'custom'},()=>({contents:'module.exports={value:7}'}))
  }}]}))
  assert.deepEqual(execute(result.outputFiles[0].text),['esm',[false,7]])
})

test('browser false yields one empty CommonJS instance without loading the disabled module',()=>{
  const files={'package.json':'{"browser":{"counter":false,"fs":false,"./server.js":false}}',
    'app.js':'import v from "counter";track([v===require("counter"),Object.keys(v),require("fs"),require("./server")])',
    'node_modules/counter/package.json':'{"type":"module"}','node_modules/counter/index.js':'broken syntax',
    'server.js':'broken syntax'}
  const result=buildSync(opts(files,{metafile:true}))
  assert.deepEqual(execute(result.outputFiles[0].text),[[true,[],{},{}]])
  assert.deepEqual(Object.keys(result.metafile.inputs).sort(),['(disabled):fs','(disabled):node_modules/counter/index.js','(disabled):server','app.js'])
  const text=printBundle(opts({...files,'app.js':'import v from "counter";v()'})).outputFiles[0].text
  assert.equal(text,'// (disabled):node_modules/counter/index.js\nvar require_counter = __commonJS({\n  "(disabled):node_modules/counter/index.js"() {\n  }\n});\n\n// app.js\nvar import_counter = __toESM(require_counter());\n(0, import_counter.default)();\n')
})

test('a broken module entry is still diagnosed during graph discovery',()=>{
  assert.throws(()=>run({'app.js':mixed,'node_modules/counter/esm.js':'export const a='}),/Expected|Unexpected|Invalid/)
  assert.throws(()=>run({'app.js':'import v from "missing";track(v)'}),/Could not resolve/)
})

test('side-effect modules share the selected factory in import order',()=>{
  const files={'app.js':'import "./read";import "./view"',
    'read.js':'track(require("counter"))','view.js':'import value from "counter";track(value)',
    'node_modules/counter/main.js':'module.exports=9'}
  assert.equal(printBundle(opts(files)).outputFiles[0].text,
    '// node_modules/counter/main.js\nvar require_main = __commonJS({\n  "node_modules/counter/main.js"(exports, module) {\n    module.exports = 9;\n  }\n});\n\n// read.js\ntrack(require_main());\n\n// view.js\nvar import_counter = __toESM(require_main());\ntrack(import_counter.default);\n')
  assert.deepEqual(run(files),[9,9])
  assert.deepEqual(run({'app.js':'import "./one";import "./two";track("app")',
    'one.js':'const key=1;track(key);require("./common")',
    'two.js':'const key=2;track(key);require("./common")',
    'common.js':'track("common")'}),[1,'common',2,'app'])
})

test('a side effect in a deferred CommonJS dependency cannot run before the call',()=>{
  const code=buildSync(opts({'app.js':'track("before");track(()=>require("./late"))',
    'late.js':'import "./inside";module.exports=7','inside.js':'track("inside")'})).outputFiles[0].text
  const seen=execute(code)
  assert.equal(seen.length,2)
  assert.equal(seen[0],'before')
  assert.equal(seen[1](),7)
  assert.equal(seen[1](),7)
  assert.deepEqual(seen.slice(2),['inside'])
})

test('an injected import is linked again when the entry uses the same CommonJS package',()=>{
  const files={'app.js':'track([shared===require("counter"),shared.value])',
    'inject.js':'import value from "counter";export {value as shared}'}
  assert.deepEqual(run(files,{inject:['inject.js']}),['main',[true,2]])
  assert.deepEqual(run({...files,'app.js':'track(shared.value)'},{inject:['inject.js']}),['esm',1])
})
