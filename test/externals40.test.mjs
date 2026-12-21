import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync,context,printBundle} from '../index.mjs'

const opts={bundle:true,format:'esm',absWorkingDir:'/app',outdir:'dist',write:false,entryPoints:['src/start.js']}
function bundle(source,external,files={},options={}) {
  return buildSync({...opts,external,files:{'src/start.js':source,...files},...options})
}
test('resolve file externals from the working directory and rebase each output without loading their contents',()=>{
  const reads=[]
  const result=bundle('import "./missing.js"; import "./vendor"; import "pkg/a";',
    ['./src/missing.js','./src/vendor.js','pkg'],{'src/vendor.js':'invalid syntax !'},
    {metafile:true,readFile(name){reads.push(name)}})
  assert.ok(!reads.includes('src/missing.js'))
  assert.equal(result.outputFiles[0].text,'// src/start.js\nimport "../src/missing.js";\nimport "../src/vendor.js";\nimport "pkg/a";\n')
  const imports=[
    {path:'../src/missing.js',kind:'import-statement',external:true},
    {path:'../src/vendor.js',kind:'import-statement',external:true},
    {path:'pkg/a',kind:'import-statement',external:true},
  ]
  assert.deepEqual(result.metafile.inputs['src/start.js'].imports,imports)
  assert.deepEqual(result.metafile.outputs['dist/start.js'].imports,imports)
  assert.deepEqual(Object.keys(result.metafile.inputs),['src/start.js'])
})

test('package subpaths and exact file names use different match rules',()=>{
  assert.throws(()=>bundle('import "./dir/child"', ['./dir']),/Could not resolve/)
  assert.throws(()=>bundle('import "lib-extra"', ['lib']),/Could not resolve/)
  assert.throws(()=>bundle('import "abc"', ['ab*bc']),/Could not resolve/)
  assert.equal(bundle('import "lib/sub"; import "./exact.js?raw"', ['lib','./exact.js?raw']).outputFiles[0].text,
    '// src/start.js\nimport "lib/sub";\nimport "./exact.js?raw";\n')
  assert.equal(bundle('import "./dir/child"', ['./dir'],{'src/dir/child.js':'record(123)'}).outputFiles[0].text,
    '// src/dir/child.js\nrecord(123);\n')
})

test('file globs match normalized paths without making the entry point external',()=>{
  const output=bundle('import "./nested/../lib.js";import "./a";', ['./src/*.js'],{'src/a.js':'bad syntax !'},{outdir:'dist/nested'})
  assert.equal(output.outputFiles[0].text,'// src/start.js\nimport "../../src/lib.js";\nimport "../../src/a.js";\n')
  assert.throws(()=>bundle('import "./wrong.txt"', ['./src/*.js']),/Could not resolve/)
})

test('relative external CSS imports and assets use the emitted stylesheet as base',()=>{
  const result=buildSync({...opts,entryPoints:['src/a.css'],files:{
    'src/a.css':'@import "./theme.css"; div {background: url(./icons/a.png)}',
  },external:['./src/theme.css','./src/icons/*.png'],metafile:true})
  assert.equal(result.outputFiles[0].text,'@import "../src/theme.css";\n\n/* src/a.css */\ndiv {\n  background: url(../src/icons/a.png);\n}\n')
  assert.deepEqual(result.metafile.outputs['dist/a.css'].imports,[
    {path:'../src/theme.css',kind:'import-rule',external:true},
    {path:'../src/icons/a.png',kind:'url-token',external:true},
  ])
})

test('public external resolution applies to resolved package targets and keeps plugin decisions',async()=>{
  const result=await build({...opts,files:{'src/start.js':'import "lib";import "./managed.js"',
    'node_modules/lib/package.json':'{"exports":"./main.js"}','node_modules/lib/main.js':'bad syntax !'},
    external:['./node_modules/lib/*.js','./src/managed.js'],plugins:[{name:'managed',setup(api){
      api.onResolve({filter:/managed/},()=>({path:'provided',external:true}))
    }}]})
  assert.equal(result.outputFiles[0].text,'// src/start.js\nimport "../node_modules/lib/main.js";\nimport "provided";\n')
})

test('external matchers are snapshotted once and resolutions are rebuilt after errors',async()=>{
  const external=['./src/plugin.js']
  let fail=false
  const ctx=await context({...opts,external,files:{'src/start.js':'import "./plugin.js"'},plugins:[{name:'retry',setup(api){
    api.onResolve({filter:/plugin/},()=>{if(fail) throw new Error('transient failure')})
  }}]})
  external[0]='else'
  try {
    const first=await ctx.rebuild()
    fail=true
    await assert.rejects(ctx.rebuild(),/transient failure/)
    fail=false
    assert.equal((await ctx.rebuild()).outputFiles[0].text,'// src/start.js\nimport "../src/plugin.js";\n')
    assert.equal(first.outputFiles[0].text,'// src/start.js\nimport "../src/plugin.js";\n')
  } finally {await ctx.dispose()}
})

test('the internal printer keeps literal pre- and post-resolution matchers separate',()=>{
  const input={...opts,files:{'src/start.js':'import "lib/child"; import "./dep.js"','node_modules/lib/child.js':'record(1)'}}
  const rules={PreResolve:{Exact:['lib']},PostResolve:{Exact:['/app/src/dep.js']}}
  assert.equal(printBundle(input,rules).outputFiles[0].text,'// node_modules/lib/child.js\nrecord(1);\n\n// src/start.js\nimport "../src/dep.js";\n')
  assert.throws(()=>printBundle({...input,write:true},rules),/read-only/)
})

const load=text=>import('data:text/javascript,'+encodeURIComponent(text))
test('external star exports remain native live bindings and exclude default even with local declarations',async()=>{
  const url='data:text/javascript,'+encodeURIComponent('export let n=1;export default 4;export function step(){n++}')
  for(const minifyWhitespace of [false,true]){
    const text=bundle('export * from "'+url+'"; export const local=7',['data:*'],{},{minifyWhitespace}).outputFiles[0].text
    const api=await load(text)
    assert.deepEqual(Object.keys(api),['local','n','step'])
    const n=api.n
    api.step()
    assert.equal(api.n,n+1)
    assert.equal(api.local,7)
  }
  const plain=bundle('export * from "remote"', ['remote']).outputFiles[0].text
  assert.equal(plain,'// src/start.js\nexport * from "remote";\n')
})

test('native external imports retain live exported locals and unbound calls',async()=>{
  const url='data:text/javascript,'+encodeURIComponent('export function check(){return this}')
  const source='import {check} from "'+url+'"; export let n=0; export function next(){n++;return check()}'
  for(const minifyWhitespace of [false,true]){
    const api=await load(bundle(source,['data:*'],{},{minifyWhitespace}).outputFiles[0].text)
    assert.equal(api.n,0)
    assert.equal(api.next(),undefined)
    assert.equal(api.n,1)
  }
})

test('external imports retain encounter order across an internal dependency',()=>{
  const text=bundle('import "one"; import {a} from "./mid"; import "three"; consume(a)',['one','two','three'],
    {'src/mid.js':'import {x} from "two";export let a=1;use(x)'}).outputFiles[0].text
  assert.equal(text,'// src/start.js\nimport "one";\n\n// src/mid.js\nimport { x } from "two";\nvar a = 1;\nuse(x);\n\n// src/start.js\nimport "three";\nconsume(a);\n')
})

test('sharing a scope cannot capture a free name or turn an internal star into an entry export',async()=>{
  const url='data:text/javascript,'+encodeURIComponent('export const hidden=4;export const Math=9')
  const src='import {Math} from "'+url+'";import {value} from "./local";export const total=Math+value'
  const output=bundle(src,['data:*'],{'src/local.js':'export const value=Math.max(2,3)'}).outputFiles[0].text
  assert.equal((await load(output)).total,12)
  const internal=bundle('import "./a";export const own=1',['data:*'],{'src/a.js':'export * from "'+url+'"'}).outputFiles[0].text
  assert.deepEqual(Object.keys(await load(internal)),['own'])
})

test('an entry point and an external file with the same path have different graph identities',()=>{
  assert.equal(bundle('import "./start.js";log()', ['./src/start.js']).outputFiles[0].text,
    '// src/start.js\nimport "../src/start.js";\nlog();\n')
})
