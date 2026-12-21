import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,context} from '../index.mjs'

const options={entryPoints:['app.js'],bundle:true,format:'esm',write:false}
const registry=(dependencies,entries=[],extra={})=>JSON.stringify({...extra,packageRegistryData:[
  [null,[[null,{packageLocation:'./',packageDependencies:dependencies}]]],
  ...entries.map(([name,...records])=>[name,records.map(([ref,path,deps=[],more={}])=>[ref,{packageLocation:path,packageDependencies:deps,...more}])])
]})
const compile=(files,opts={})=>buildSync({...options,files,...opts}).outputFiles[0].text
function values(files) {
  const out=[]
  Function('record',compile(files))(v=>out.push(v))
  return out
}

test('PnP locators use the closest importer, package aliases and package exports',()=>{
  const files={
    'app.js':'import "alias";import "lib/value"',
    '.pnp.data.json':registry([['alias',['dep','a']],['lib','b']],[
      ['dep',['a','./vendor/dep/',[['lib','c']]]],
      ['lib',['b','./two/'],['c','./three/']]
    ]),
    'vendor/dep/index.js':'import "lib/value"',
    'two/package.json':'{"exports":{"./value":"./two.js"}}',
    'two/two.js':'record(2)',
    'three/package.json':'{"exports":{"./value":"./three.js"}}',
    'three/three.js':'record(3)',
    'node_modules/alias/index.js':'record(0)'
  }
  assert.deepEqual(values(files),[3,2])
  assert.throws(()=>compile({...files,'app.js':'import "lib/two"'}),/Could not resolve/)
})

test('a missing peer cannot leak through node_modules or an excluded fallback',()=>{
  const base={'app.js':'import "pkg"','pkg/index.js':'import "peer"',
    'peer/index.js':'record(42)','node_modules/peer/index.js':'record(0)'}
  const run=extra=>values({...base,'.pnp.data.json':registry([['pkg','v1'],['peer','v1']],
    [['pkg',['v1','./pkg/',[['peer',null]]]],['peer',['v1','./peer/']]],extra)})
  assert.throws(()=>run({}),/peer/)
  assert.deepEqual(run({enableTopLevelFallback:true}),[42])
  assert.throws(()=>run({enableTopLevelFallback:true,fallbackExclusionList:[['pkg',['v1']]]}),/peer/)
})

test('virtual package instances share bytes but retain distinct peer resolution',()=>{
  const files={'app.js':'import "left"; import "right"',
    '.pnp.data.json':registry([['left',['x','a']],['right',['x','b']]],[
      ['x',['a','./store/__virtual__/one/1/pkg/',[['peer','a']]],['b','./store/$$virtual/two/1/pkg/',[['peer','b']]]],
      ['peer',['a','./a/'],['b','./b/']]
    ]),
    'pkg/index.js':'import "./inner"',
    'pkg/inner.js':'import "peer"; record(0)',
    'a/index.js':'record(1)','b/index.js':'record(2)'}
  assert.deepEqual(values(files),[1,0,2,0])
})

test('config packages resolve through PnP exports without recursively loading the same config',()=>{
  const files={
    'app.jsx':'record(<div/>)',
    'tsconfig.json':'{"extends":"@demo/config/browser"}',
    '.pnp.data.json':registry([['@demo/config','local']],[['@demo/config',['local','./configs/']]]),
    'configs/package.json':'{"exports":{"./browser":"./browser.json"}}',
    'configs/browser.json':'{"compilerOptions":{"jsxFactory":"make"}}'
  }
  assert.equal(compile(files,{entryPoints:['app.jsx']}),'// app.jsx\nrecord(/* @__PURE__ */ make("div", null));\n')
})

test('virtual manifest locations cannot send the input callback outside its working tree',()=>{
  const requests=[]
  const files={'app.js':'import "demo"','.pnp.data.json':registry([['demo','a']],[['demo',['a','./cache/__virtual__/x/3/out/']]])}
  assert.throws(()=>buildSync({...options,absWorkingDir:'/demo',readFile(path){
    requests.push(path)
    return files[path]
  }}),/virtual root|Invalid .*location/)
  assert.equal(requests.some(p=>p.startsWith('/') || p.includes('..') || p.startsWith('out/')),false)
})

test('rebuilds observe changed manifests and recover from invalid metadata',async()=>{
  const manifest=v=>registry([['pkg',v]],[['pkg',['a','./one/'],['b','./two/']]])
  const data={'app.js':'import "pkg"','one/index.js':'record(1)','two/index.js':'record(2)','.pnp.data.json':manifest('a')}
  const ctx=await context({...options,readFile:p=>data[p]})
  try{
    const rebuild=async()=>(await ctx.rebuild()).outputFiles[0].text
    assert.equal(await rebuild(),'// one/index.js\nrecord(1);\n')
    data['.pnp.data.json']='{'
    await assert.rejects(rebuild(),/Invalid .*pnp/)
    data['.pnp.data.json']=manifest('b')
    assert.equal(await rebuild(),'// two/index.js\nrecord(2);\n')
  }finally{await ctx.dispose()}
})

test('inline PnP manifests are parsed as data without running JavaScript',()=>{
  const data=registry([['pkg','v1']],[['pkg',['v1','./pkg/']]])
  for(const [name,setup,payload] of [
    ['.pnp.js','',data],
    ['.pnp.cjs','','JSON.parse('+JSON.stringify(data)+')'],
    ['.pnp.cjs','const DATA='+JSON.stringify(data)+';','JSON.parse(DATA)']
  ]) {
    const files={'app.js':'import "pkg"','pkg/index.js':'record(42)',[name]:
      '#!/usr/bin/env node\nthrow new Error("must not run");\n'+setup+
      'function $$SETUP_STATE(hydrateRuntimeState,basePath){return hydrateRuntimeState('+payload+',basePath)}'}
    assert.deepEqual(values(files),[42])
  }
})

test('linked defaults get fresh file names without capturing user bindings or globals',()=>{
  const files={
    'app.js':'import a from "./util";import b from "./other";record(a());record(b)',
    'util.js':'export default function() {}',
    'other.js':'export default answer'
  }
  assert.equal(compile(files,{format:'iife'}),
    '(() => {\n  // util.js\n  function util_default() {\n  }\n\n  // other.js\n  var other_default = answer;\n\n  // app.js\n  record(util_default());\n  record(other_default);\n})();\n')
  const capture={'app.js':'import v from "./other"; function log(other_default){record(v+other_default)} log(2)',
    'other.js':'export default answer'}
  const out=[]
  Function('record','answer',compile(capture,{format:'iife'}))(x=>out.push(x),40)
  assert.deepEqual(out,[42])
  const writes={'app.js':'import v from "./set"; v()',
    'set.js':'export default function(){Object.freeze({}).x=42}'}
  assert.throws(()=>Function(compile(writes,{format:'iife'}))(),TypeError)
})
