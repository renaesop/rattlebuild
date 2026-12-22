import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync} from '../index.mjs'

function options(entry,source,other={}) {
  return {bundle:false,files:{'entry.js':entry,...other,'forward.js':source},entryPoints:['entry.js'],
    inject:[...Object.keys(other),'forward.js'].map(path=>'./'+path),write:false}
}
const run=source=>import('data:text/javascript,'+encodeURIComponent(source))
const emit=opts=>buildSync(opts).outputFiles[0].text

test('an unbundled forwarder keeps quoted module names and does not load the dependency',async()=>{
  const args=options('let api_read=2; capture(api.read,api_read)','export {"api.read"} from "package-no-install"')
  const seen=[]
  const {outputFiles}=await build({...args,plugins:[{name:'observe',setup(api){
    api.onResolve({filter:/^package-no-install$/},arg=>{seen.push(arg.kind)})
    api.onLoad({filter:/package-no-install/},()=>{throw Error('forwarder loaded dependency')})
  }}]})
  assert.deepEqual(seen,['import-statement'])
  assert.equal(outputFiles[0].text,'import { "api.read" as api_read2 } from "package-no-install";\nlet api_read = 2;\ncapture(api_read2, api_read);\n')
  assert.throws(()=>emit({...args,bundle:true}),/Could not resolve "package-no-install"/)
  assert.throws(()=>emit(options('api.read++','export {"api.read"} from "dep"')),/Cannot assign to "api.read"/)
})

test('mixed local and forwarded injection keeps live ESM reads and bare receivers',async()=>{
  const dependency='let k=7;function step(){if(this!==undefined)throw Error("receiver"); k++}export {k as "odd name",step as "my.step"}'
  const path='data:text/javascript,'+encodeURIComponent(dependency)
  const forward='export {"odd name" as "api.value","my.step" as "api.step"} from "dep"'
  for(const entry of [
    'const before=api.value;api.step();capture([before,api.value,read()])',
    'const before=api.value;api.step();export const observed=[before,api.value,read()]',
  ]) {
    const args=options(entry,forward,{'value.js':'export function read(){return 23}'})
    const {outputFiles}=await build({...args,plugins:[{name:'bridge',setup(api){
      api.onResolve({filter:/^dep$/},()=>({external:true,path:path+(entry.includes('capture')?'#script':'#esm')}))
    }}]})
    const code=outputFiles[0].text
    assert.match(code,/import .*"odd name" as /)
    assert.doesNotMatch(code,/require\(/)
    const source=entry.includes('capture')?'export let observed;function capture(x){observed=x}\n'+code:code
    const {observed}=await run(source)
    assert.deepEqual(observed,[7,8,23])
  }
})

test('mixed pass-through injection skips unused pure providers and preserves the entry binding',()=>{
  const opts=options('let item=7; observe(item,result,shim.run)', 'export {"shim.run"} from "runtime"',{
    'a.js':'export let result={key:3}; export let item=sideEffect()',
    'b.js':'export let unused=/* @__PURE__ */ ignored()',
    'c.js':'observe("loaded")',
  })
  const code=emit({...opts,treeShaking:true})
  assert.doesNotMatch(code,/ignored|require\(/)
  assert.match(code,/import \{ "shim.run" as shim_run \} from "runtime"/)
  assert.match(code,/let item = 7;/)
  assert.ok(code.indexOf('sideEffect()')<code.indexOf('observe("loaded")'))
})

test('arbitrary forwarded names cannot escape the generated import clause',async()=>{
  const name='a" } from "surprise"; throw 1; //\nline'
  const args=options('export const value=api.key','export {'+JSON.stringify(name)+' as "api.key"} from "pkg"')
  const url='data:text/javascript,'+encodeURIComponent('const x=15;export {x as '+JSON.stringify(name)+'}')
  const {outputFiles}=await build({...args,plugins:[{name:'bridge',setup(api){
    api.onResolve({filter:/^pkg$/},()=>({external:true,path:url}))
  }}]})
  assert.equal((await run(outputFiles[0].text)).value,15)
})

test('relative re-exports retain their source specifier and skip dependency I/O',async()=>{
  const args=options('capture(api.cool)','export {"api.cool"} from "./dependency.js"')
  const seen=[]
  const {outputFiles}=await build({...args,plugins:[{name:'loader',setup(api){
    api.onLoad({filter:/dependency/},args=>{seen.push(args.path);return {contents:'throw 1'}})
  }}]})
  assert.deepEqual(seen,[])
  assert.equal(outputFiles[0].text,'import { "api.cool" as api_cool } from "./dependency.js";\ncapture(api_cool);\n')
  assert.throws(()=>emit({...args,supported:{'arbitrary-module-namespace-names':false}}),/as an import name/)
})

test('mixed injection retains the entry TDZ, const errors, shadowed globals and authored unused bindings',async()=>{
  const forward='export {"api.run"} from "data:text/javascript,let%20x%3D2%3Bexport%20%7Bx%20as%20%22api.run%22%7D"'
  const output=entry=>emit(options(entry,forward,{'local.js':'export let local=1'}))
  const code=output('const unused=7;let observed=[typeof local2,typeof api_run,api.run,local]')
  assert.match(code,/const unused = 7;/)
  const mod=await run(code+'\nexport {observed}')
  assert.deepEqual(mod.observed,['undefined','undefined',2,1])
  await assert.rejects(run(output('use(x,local,api.run);let x=2;function use(){}')),ReferenceError)
  await assert.rejects(run(output('const x=api.run;x=local')),TypeError)
})

test('bundled CommonJS reads quoted exports at each call with an unbound receiver',()=>{
  const source='capture(api.run(),api.run())'
  const options1=options(source,'export {"api.run"} from "runtime"')
  const code=emit({...options1,bundle:true,format:'cjs',external:['runtime']})
  const seen=[]
  const dep={get ['api.run'](){seen.push('get');return function(){'use strict';return this===undefined}}}
  Function('require','capture',code)(name=>{seen.push(name);return dep},(...values)=>seen.push(values))
  assert.deepEqual(seen,['runtime','get','get',[true,true]])
})

test('a provider can forward an external name alongside independent local declarations',async()=>{
  const dep='data:text/javascript,'+encodeURIComponent('const x=9;export {x as "remote.x"}')
  const provider='export let local=5; export {"remote.x"} from "uninstalled"; local++'
  for(const entry of ['const result=[local,remote.x]', 'export const result=[local,remote.x]']) {
    const settings=options(entry,provider)
    assert.match(emit(settings),/from "uninstalled"/)
    const {outputFiles}=await build({...settings,plugins:[{name:'map',setup(api){
      api.onResolve({filter:/^uninstalled$/},()=>({path:dep,external:true}))
    }}]})
    const tail=entry.startsWith('export')?'':'\nexport {result}'
    assert.deepEqual((await run(outputFiles[0].text+tail)).result,[6,9])
  }
})

test('a missing re-export fails during instantiation before provider or entry effects run',async()=>{
  const opts=options('throw Error("entry:"+api.read)',
    'export {"api.read"} from "data:text/javascript,export%20const%20other%3D1"; throw Error("provider")')
  const source=emit(opts)
  await assert.rejects(run(source),error=>error instanceof SyntaxError && /api\.read/.test(error.message))
})
