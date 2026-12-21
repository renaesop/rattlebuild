import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SourceMap} from 'node:module'
import {buildSync,printBundle} from '../index.mjs'

const options=(src,extra)=>({format:'esm',write:false,entryPoints:['app.js'],files:{'app.js':src},bundle:true,...extra})
const compile=(source,extra)=>buildSync(options(source,extra)).outputFiles.find(f=>!f.path.endsWith('.map')).text
const run=(source,extra,load)=>{
  const results=[]
  Function('send','require','return (function(){'+compile(source,extra)+'})()')((...args)=>results.push(args),load)
  return results
}

test('ESM package markers determine the namespace even in a file without import or export syntax',()=>{
  for(const format of ['esm','cjs','iife'])for(const minify of [false,true]){
    for(const [ext,type,common] of [['mjs','',false],['mts','',false],['js','module',false],['ts','module',false],
      ['js','commonjs',true],['js','',true],['cjs','module',true],['cts','module',true]]){
      const files={'app.js':'import * as ns from "pkg";send(Object.keys(ns),"default" in ns,ns.default===undefined)',
        'node_modules/pkg/package.json':JSON.stringify({type,main:'lib.'+ext}),['node_modules/pkg/lib.'+ext]:''}
      assert.deepEqual(run('',{format,minify,files}),[[common?['default']:[],common,!common]],ext+' '+type+' '+format)
    }
  }
})

test('dynamic imports and require agree on an explicitly empty module',async()=>{
  const files={'app.js':'send(import("./empty.mjs"),require("./empty.mjs").__esModule)',
    'empty.mjs':'// empty'}
  const [[pending,marker]]=run('',{files})
  assert.equal(marker,true)
  assert.deepEqual(Object.keys(await pending),[])
  assert.throws(()=>compile('',{files:{...files,'app.js':'import missing from "./empty.mjs";send(missing)'}}),/default/)
})

test('unbound require is callable before the host installs a loader and forwards subsequent calls',()=>{
  const src='const load=require;send(typeof require,load);send({require},()=>require("x","y"))'
  for(const format of ['iife','esm']) for(const minify of [false,true]){
    const calls=[]
    const install=Function('send','require',compile(src,{format,minify})+'\nreturn value=>{require=value}')((...args)=>calls.push(args))
    const [[type,load],[object,multi]]=calls
    assert.equal(type,'function')
    assert.equal(object.require,load)
    assert.throws(()=>load('missing'),/Dynamic require of "missing" is not supported/)
    function host(...args){return [this?.id,...args]}
    host.resolve=x=>'found:'+x
    install(host)
    assert.deepEqual(load.call({id:3},'a','b'),[3,'a','b'])
    assert.deepEqual(multi(),[undefined,'x','y'])
    assert.equal(load.resolve('lib'),'found:lib')
  }
})

test('host reads preserve identity, shadows, shorthand and helper-name collisions',()=>{
  function load(x){return x}
  for(const format of ['iife','esm','cjs']){
    const src='const __require=9;function f(require){return require(4)}const obj={require:2};send(require,f(x=>x+1),__require,obj.require)'
    assert.deepEqual(run(src,{format},load),[[load,5,9,2]])
    assert.deepEqual(run('const require=x=>x+3;send(require(4),typeof require)',{format}),[[7,'function']])
    assert.deepEqual(run('send(typeof require)',{format}),[[format==='cjs'?'undefined':'function']])
  }
  assert.equal(printBundle(options('const load=require;load("a")')).outputFiles[0].text,
    '// app.js\nvar load = __require;\nload("a");\n')
  assert.equal(printBundle(options('require();require("x","y")')).outputFiles[0].text,
    '// app.js\n__require();\n__require("x", "y");\n')
})

test('runtime require coexists with static bundled calls, maps, pure annotations and target lowering',()=>{
  const files={'app.js':'var saved=require;\nsend(require("./lib"),saved(name));','lib.js':'module.exports=7'}
  for(const format of ['esm','iife']){
    for(const target of ['es5','esnext']){
      const out=buildSync(options('',{format,target,files,sourcemap:'external',outdir:'out',pure:['unused']})).outputFiles
      const code=out.find(o=>o.path.endsWith('.js')).text
      const map=new SourceMap(JSON.parse(out.find(o=>o.path.endsWith('.map')).text))
      const log=[]
      Function('send','name','require',code)((...args)=>log.push(args),'later',id=>id+'!')
      assert.deepEqual(log,[[7,'later!']])
      const lines=code.slice(0,code.indexOf('send(')).split('\n')
      const pos=map.findEntry(lines.length-1,lines.at(-1).length)
      assert.match(pos.originalSource,/app\.js$/)
      assert.deepEqual([pos.originalLine,pos.originalColumn],[1,0])
    }
  }
  assert.doesNotMatch(compile('',{files:{...files,'app.js':'send(require("./lib"))'}}),/Dynamic require/)
})

test('explicit module metadata disables sloppy block copies even without imports',async()=>{
  for(const file of ['main.mjs','main.mts','main.js']){
    const files={[file]:'if(true){function f(){return 3}}send(typeof f)','package.json':'{"type":"module"}'}
    assert.deepEqual(run('',{entryPoints:[file],files}),[['undefined']])
    assert.throws(()=>compile('',{entryPoints:[file],files:{...files,[file]:'if(true)function f(){}'}}),/strict mode|module/)
  }
})

test('runtime require preserves asynchronous entry evaluation',async()=>{
  const text=compile('export const type=await Promise.resolve(typeof require)')
  const m=await import('data:text/javascript,'+encodeURIComponent(text))
  assert.equal(m.type,'function')
})

test('lexical declarations can shadow Node wrapper parameters without a redeclaration error',()=>{
  const actual=[]
  const text=compile('const require=x=>x+1;let module=5;const exports=8;send(require(2)+module+exports)',{format:'cjs'})
  Function('require','module','exports','send',text)(null,{exports:{}},{},n=>actual.push(n))
  assert.deepEqual(actual,[16])
})

test('a late loader can be used by two dependencies without capturing a sibling binding',()=>{
  const files={'app.js':'import "./one";import "./two";const __require=4;send(__require)',
    'one.js':'const Proxy=2;send([typeof require,Proxy]);',
    'two.js':'send(require);'}
  const [[a],[f],[b]]=run('',{files})
  assert.deepEqual(a,['function',2])
  assert.equal(typeof f,'function')
  assert.equal(b,4)
})

test('a module with top-level await cannot replace the loader intrinsics',async()=>{
  for(const extra of [{},{minify:true},{sourcemap:'external',outdir:'out'}]){
    const src='export const Error=1,Proxy=2;export const load=await Promise.resolve(require)'
    const text=compile(src,extra)
    const mod=await import('data:text/javascript,'+encodeURIComponent(text))
    assert.deepEqual([mod.Error,mod.Proxy],[1,2])
    assert.throws(()=>mod.load('later'),{name:'Error',message:'Dynamic require of "later" is not supported'})
    const saved=Object.getOwnPropertyDescriptor(globalThis,'require')
    try{
      globalThis.require=Object.assign(()=>42,{resolve:key=>'loaded:'+key})
      assert.equal(mod.load.resolve('later'),'loaded:later')
      assert.equal(mod.load('later'),42)
    }finally{
      if(saved)Object.defineProperty(globalThis,'require',saved)
      else delete globalThis.require
    }
  }
})

test('a sibling module cannot inject its local require into an asynchronous entry',async()=>{
  const files={'app.js':'import {x} from "./other.js";export const load=await Promise.resolve(require);export {x}',
    'other.js':'const require=3;export const x=require'}
  const mod=await import('data:text/javascript,'+encodeURIComponent(compile('',{files})))
  assert.equal(mod.x,3)
  assert.equal(typeof mod.load,'function')
  assert.throws(()=>mod.load('x'),/Dynamic require of "x" is not supported/)
  const prefix='export const globalThis=3;'
  const source='export const load=await Promise.resolve(require)'
  const other=await import('data:text/javascript,'+encodeURIComponent(compile(prefix+source)))
  assert.equal(other.globalThis,3)
  assert.equal(typeof other.load,'function')
  assert.throws(()=>compile(prefix+'export const Proxy=1;'+source),/Cannot isolate dynamic require/)
})
