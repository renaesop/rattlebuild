import test from 'node:test'
import assert from 'node:assert/strict'
import {printBundle,buildSync} from '../index.mjs'

function options(code,files={}) {
  return {files:{'main.js':code,...files},entryPoints:['main.js'],bundle:true,format:'esm',write:false,logLevel:'debug'}
}
const point=({file,line,column,length})=>[file,line,column,length]
const output=result=>new TextDecoder().decode(result.outputFiles[0].contents)

test('module receiver diagnostics are once per module, byte located, and separate from warnings',()=>{
  const opts=options('/*é*/ export const a=[this,this,()=>this,function(){return this}]')
  const result=printBundle(opts)
  assert.equal(result.scanDebugCount,1)
  assert.equal(result.warnings.length,0)
  const [msg]=result.debugMessages
  assert.equal(msg.id,'this-is-undefined-in-esm')
  assert.deepEqual(point(msg.location),['main.js',1,23,4])
  assert.equal(msg.location.suggestion,'undefined')
  assert.deepEqual(point(msg.notes[0].location),['main.js',1,7,6])
  assert.match(output(result),/\[void 0, void 0,/)
  assert.match(output(result),/return this/)
  const normal=buildSync(opts)
  assert.equal(normal.debugMessages,undefined)
  assert.deepEqual(normal.warnings,[])
  assert.equal(printBundle({...opts,logLevel:'warning'}).debugMessages,undefined)
  assert.equal(printBundle({...opts,logOverride:{'this-is-undefined-in-esm':'warning'}}).warnings.length,1)
  const guard=printBundle(options('export var safe=this && (()=>this.prop)'))
  assert.deepEqual(guard.debugMessages,[])
  assert.doesNotMatch(output(guard),/\bthis\b/)
})

test('indirect require skips calls, member access, and lexically shadowed identifiers',()=>{
  const result=printBundle(options('use([require]);\nrequire=x;\nuse(require.cache,require[key]); function f(require){use(require)}; require("./inner")',{'inner.js':'observe()'}))
  assert.deepEqual(result.debugMessages.map(m=>[m.id,...point(m.location)]),
    [['indirect-require','main.js',1,5,7],['indirect-require','main.js',2,0,7]])
  assert.equal(result.scanDebugCount,2)
  assert.deepEqual(result.warnings,[])
})

test('a shadowed package condition points to the first unused key and notes the earlier key',()=>{
  const opts=options('import "pkg"',{'node_modules/pkg/package.json':'{"exports":{".":{"default":"./ok.js","dev":"./other.js"}}}','node_modules/pkg/ok.js':'run()'})
  const result=printBundle(opts)
  assert.equal(result.scanDebugCount,1)
  assert.equal(result.warnings.length,0)
  const [msg]=result.debugMessages
  assert.equal(msg.text,'The condition "dev" here will never be used as it comes after "default"')
  assert.deepEqual(point(msg.location),['node_modules/pkg/package.json',1,37,5])
  assert.deepEqual(point(msg.notes[0].location),['node_modules/pkg/package.json',1,17,9])
  assert.deepEqual(printBundle({...opts,logOverride:{'package.json':'silent'}}).debugMessages,[])
})

test('ambiguous star exports are reported after scan, in encounter order',()=>{
  const opts=options('export * from "./a";export * from "./b"',{'a.js':'export let dup=1','b.js':'export let dup=2'})
  const result=printBundle(opts)
  assert.equal(result.scanDebugCount,0)
  assert.equal(result.debugMessages.length,1)
  const [msg]=result.debugMessages
  assert.equal(msg.location,null)
  assert.equal(msg.text,'Re-export of "dup" in "main.js" is ambiguous and has been removed')
  assert.deepEqual(msg.notes.map(x=>point(x.location)),[['a.js',1,11,3],['b.js',1,11,3]])
  assert.equal(printBundle({...opts,logOverride:{'ambiguous-reexport':'warning'}}).warnings.length,1)
})

test('an erased exported namespace keeps the module receiver and the original byte offset',()=>{
  const result=printBundle({...options(''),entryPoints:['main.ts'],files:{'main.ts':'export namespace Hidden {} use(this)'}})
  assert.equal(result.debugMessages.length,1)
  assert.deepEqual(point(result.debugMessages[0].location),['main.ts',1,31,4])
  assert.deepEqual(point(result.debugMessages[0].notes[0].location),['main.ts',1,0,6])
  assert.match(output(result),/use\(void 0\)/)
})

test('module guards retain class and ordinary function receivers and short-circuit correctly',()=>{
  const source='export class C { value=this; static self=this; method(){ return this } }\n'+
    'export const guard=this && fail(); export const fallback=this || this?.x'
  const result=buildSync(options(source))
  return import('data:text/javascript,'+encodeURIComponent(output(result))).then(({C,guard,fallback})=>{
    const c=new C
    assert.equal(C.self,C)
    assert.equal(c.value,c)
    assert.equal(c.method(),c)
    assert.equal(guard,undefined)
    assert.equal(fallback,undefined)
  })
})

test('lowered async arrows return the inherited undefined receiver and preserve parameters',async()=>{
  const source='export const f=async (a,b)=>this'
  const result=buildSync({...options(source),target:'es2016'})
  const {f}=await import('data:text/javascript,'+encodeURIComponent(output(result)))
  assert.equal(f.length,2)
  assert.equal(await f.call({}),undefined)
  assert.match(output(result),/return void 0;/)
})

test('tree shaking discards bare reads of the generated require helper only',()=>{
  const opts=options('let a=[require]; let b=require; let c=require[effect()]; let d=require.cache;')
  const result=printBundle({...opts,treeShaking:true})
  assert.deepEqual(result.debugMessages.map(x=>x.id),['indirect-require','indirect-require'])
  const code=output(result)
  assert.doesNotMatch(code,/\b[ab] =/)
  assert.match(code,/__require\[effect\(\)\]/)
  assert.match(code,/__require\.cache/)
  assert.match(output(printBundle({...opts,treeShaking:false})),/a = \[__require\]/)
  const shadows=printBundle({...options('let a=[require]; let require=load()'),treeShaking:true})
  assert.deepEqual(shadows.debugMessages,[])
  assert.match(output(shadows),/a = \[require\]/)
})

test('inserted JSX factory references use the module receiver but only authored reads trigger diagnostics',()=>{
  const jsx=source=>printBundle({...options(''),entryPoints:['x.jsx'],files:{'x.jsx':source},jsxFactory:'this.init'})
  const generated=jsx('export const x=<x />')
  assert.match(output(generated),/\(void 0\)\.init/)
  assert.deepEqual(generated.debugMessages,[])
  const authored=jsx('export const x=<x />; use(this)')
  assert.deepEqual(point(authored.debugMessages[0].location),['x.jsx',1,26,4])
  const ts=printBundle({...options(''),entryPoints:['x.ts'],files:{'x.ts':'export enum E { A } use(this)'}})
  assert.deepEqual(point(ts.debugMessages[0].location),['x.ts',1,24,4])
})

test('scan failure preserves earlier debug messages and explicit overrides',()=>{
  const opts=options('import "./absent"; export const x=this')
  assert.throws(()=>printBundle(opts),failure=>{
    assert.equal(failure.scanWarningCount,null)
    assert.equal(failure.scanDebugCount,null)
    assert.deepEqual(failure.debugMessages.map(x=>x.id),['this-is-undefined-in-esm'])
    assert.equal(failure.errors.length,1)
    return true
  })
  assert.throws(()=>printBundle({...options('use(require)'),logOverride:{'indirect-require':'error'}}),failure=>{
    assert.equal(failure.scanDebugCount,null)
    assert.deepEqual(failure.debugMessages,[])
    assert.deepEqual(failure.errors.map(x=>x.id),['indirect-require'])
    return true
  })
})

test('imports that are undefined in a dependency keep their downgraded level',()=>{
  const opts=options('import "pkg"',{
    'node_modules/pkg/index.js':'import * as ns from "./dep"; log(ns.missing)',
    'node_modules/pkg/dep.js':'export let valid=1'
  })
  const result=printBundle(opts)
  assert.deepEqual(result.debugMessages.map(x=>x.id),['import-is-undefined'])
  assert.deepEqual(result.warnings,[])
  assert.equal(result.scanDebugCount,0)
  assert.equal(printBundle({...opts,logLevel:'warning'}).warnings.length,0)
})

test('the re-export note points at the alias and dead branches retain diagnostics without resolving calls',()=>{
  const result=printBundle(options('export * from "./a";export * from "./b"',{
    'a.js':'export let x=1','b.js':'export let b = 3; export { b as x }'
  }))
  assert.deepEqual(point(result.debugMessages[0].notes[1].location),['b.js',1,32,1])
  const guarded=printBundle(options('export const x=this && require; export const y=this && require("./missing")'))
  assert.deepEqual(guarded.debugMessages.map(x=>x.id),['indirect-require'])
  assert.doesNotMatch(output(guarded),/require|missing/)
})
