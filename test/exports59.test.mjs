import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function build(source,options={},files={}) {
  return buildSync({files:{'entry.js':source,...files},entryPoints:['entry.js'],write:false,
    bundle:true,format:'iife',globalName:'Library',...options}).outputFiles[0].text
}

for(const bundle of [true,false]) {
  const opts=bundle?{external:['pkg']}:{bundle}
  test((bundle?'bundle':'conversion')+' returns live external exports without changing the surrounding host',()=>{
    for(const minifyWhitespace of [false,true]) {
      const code=build('export * from "pkg";export {v as "other-v"} from "pkg";export * as all from "pkg"',
        {...opts,minifyWhitespace,globalName:'Library["api-v1"]'})
      let reads=0,n=12
      const dep=Object.create({inherited:'no'})
      Object.defineProperties(dep,{
        v:{get(){reads++;return n},enumerable:true},
        hidden:{get(){throw new Error('hidden getter')}},
        ['__proto__']:{value:23,enumerable:true},
        default:{value:'ignored',enumerable:true}
      })
      const calls=[],host=Object.freeze({untouched:true})
      const result=Function('exports','require',code+'\nreturn Library["api-v1"]')(host,id=>{calls.push(id);return dep})
      assert.deepEqual(calls,['pkg'])
      assert.equal(reads,0)
      assert.equal(Object.getPrototypeOf(result),Object.prototype)
      assert.equal(Object.hasOwn(result,'inherited'),false)
      assert.deepEqual(Object.keys(result).sort(),['__proto__','all','other-v','v'])
      assert.equal(result.__proto__,23)
      assert.equal(result.__esModule,true)
      assert.equal(result.all.default,dep)
      assert.equal(result.v,12)
      n=42
      assert.equal(result['other-v'],42)
      assert.equal(result.all.v,42)
      assert.equal(reads,3)
      assert.equal(Object.getOwnPropertyDescriptor(result,'hidden').enumerable,false)
      assert.throws(()=>result.hidden,/hidden getter/)
    }
  })
  test((bundle?'bundle':'conversion')+' leaves the previous global in place if a later dependency throws',()=>{
    const code=build('export * from "pkg";export * as more from "pkg/sub"',opts)
    const prev={},err=new Error('load failed'),calls=[]
    const get=Function('Library','require','try{'+code+'}catch(error){return [Library,error]}')
    const [value,error]=get(prev,id=>{calls.push(id);if(id==='pkg/sub')throw err;return {first:1}})
    assert.equal(value,prev)
    assert.equal(error,err)
    assert.deepEqual(calls,['pkg','pkg/sub'])
  })
}

test('named IIFE exposes a separate host object and keeps its internal namespace live',()=>{
  for(const minifyWhitespace of [true,false]) {
    const code=build('export let n=1;export function next(){n++}export * as self from "./entry"',{minifyWhitespace})
    const mod=Object.freeze({exports:Object.freeze({})})
    const api=Function('module','exports',code+'\nreturn Library')(mod,mod.exports)
    assert.equal(Object.getPrototypeOf(api),Object.prototype)
    assert.equal(api.__esModule,true)
    assert.notEqual(api.self,api)
    assert.equal('__esModule' in api.self,false)
    assert.equal(api.self.self,api.self)
    assert.equal(api.self.n,1)
    api.next()
    assert.equal(api.self.n,2)
    assert.equal(api.n,2)
    api.self.next()
    assert.equal(api.n,3)
  }
})

test('indirect ESM re-exports preserve the original module namespace and default',async()=>{
  const code=build('export {ns,join as j,default as path} from "./relay";export {default as os} from "node:os"',
    {format:'esm',globalName:undefined,platform:'node'},
    {'relay.js':'export * as ns from "node:path";export {join,default} from "node:path"'})
  const result=await import('data:text/javascript,'+encodeURIComponent(code))
  const paths=await import('node:path')
  assert.equal(result.ns,paths)
  assert.equal(result.path,paths.default)
  assert.equal(result.j,paths.join)
  assert.equal(result.os,(await import('node:os')).default)
})

test('a missing indirect binding rejects ESM instantiation instead of exporting undefined',async()=>{
  const code=build('export {doesNotExist as v} from "./relay"',{format:'esm',globalName:undefined,platform:'node'},
    {'relay.js':'export {doesNotExist} from "node:path"'})
  await assert.rejects(import('data:text/javascript,'+encodeURIComponent(code)),/does not provide an export named 'doesNotExist'/)
})

for(const format of ['iife','cjs']) {
  test(format+' re-exports a CommonJS dependency once through multiple relays',()=>{
    const code=build('export {number as value} from "./relay";export * as lib from "./lib";export {again} from "./relay"',
      {format,globalName:format==='iife'?'Library':undefined},{
        'relay.js':'import * as again from "./lib";export {again};export {number} from "./lib"',
        'lib.js':'observe(this===exports);module.exports=source'
      })
    const events=[],mod={exports:{}}
    let n=5
    const source=Object.defineProperty({},'number',{get(){events.push('read');return n}})
    const api=Function('module','observe','source',code+'\nreturn '+(format==='iife'?'Library':'module.exports'))(
      mod,x=>events.push(x),source)
    assert.deepEqual(events,[true])
    assert.equal(Object.getPrototypeOf(api),Object.prototype)
    assert.equal(api.__esModule,true)
    assert.equal(api.lib.default,source)
    assert.equal(api.lib,api.again)
    assert.equal(api.value,5)
    n=42
    assert.equal(api.again.number,42)
    assert.deepEqual(events,[true,'read','read'])
  })
}

test('a CommonJS re-export publishes entry getters before executing its dependency',()=>{
  const code=build('export {v} from "./leaf"',{format:'cjs',globalName:undefined},
    {'leaf.js':'inspect();exports.v=7'})
  const mod={exports:{}}
  Function('module','inspect',code)(mod,()=>{
    assert.equal(typeof Object.getOwnPropertyDescriptor(mod.exports,'v').get,'function')
  })
  assert.equal(mod.exports.v,7)
})

test('Node conversion preserves declarations and exposes own special names to ESM importers',async t=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {pathToFileURL}=await import('node:url')
  const root=mkdtempSync(join(tmpdir(),'rb-interop-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const code=build('export const __proto__=41;export let number=1;export function step(){number++}',
    {globalName:undefined,format:'cjs',platform:'node',bundle:false})
  const file=join(root,'library.cjs')
  writeFileSync(file,code)
  const api=await import(pathToFileURL(file))
  assert.equal(api.__proto__,41)
  assert.equal(api.number,1)
  assert.equal(Object.getPrototypeOf(api.default),Object.prototype)
  api.step()
  assert.equal(api.default.number,2)
  assert.match(code,/const __proto__ = 41;/)
})

test('external values stay live across two ESM relay levels and local name collisions',async()=>{
  for(const minify of [false,true]) {
    const code=build('export {n as count,increment} from "./one";export const n=42',
      {format:'esm',globalName:undefined,external:['data:*'],minify},{
        'one.js':'export * from "./two"',
        'two.js':'export {n,increment} from "data:text/javascript,export let n=7;export function increment(){n++}#'+minify+'"'
      })
    const api=await import('data:text/javascript,'+encodeURIComponent(code))
    assert.equal(api.n,42)
    assert.equal(api.count,7)
    api.increment()
    assert.equal(api.count,8)
    assert.equal(api.n,42)
  }
})
