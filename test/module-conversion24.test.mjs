import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync, buildSync} from '../index.mjs'

function execute(source,options,resolve) {
  const {code}=transformSync(source,options)
  const module={exports:{}}
  return Function('module','exports','require',code+'\nreturn '+(options.format==='iife'?'Library':'module.exports'))(module,module.exports,resolve)
}

for(const format of ['cjs','iife']) for(const minify of [false,true]){
  const label=format+' minify='+minify
  const opts={format,minify,globalName:format==='iife'?'Library':undefined}
  test('format conversion reads each import when used, '+label,()=>{
    const events=[]
    let current=3
    const dep={__esModule:true,get default(){events.push('d');return current},get n(){events.push('n');return current}}
    const lib=execute('import value from "pkg";import {n as x} from "pkg";export function read(){return [x,value,x]};export {x as latest}',opts,id=>{
      events.push(id)
      return dep
    })
    assert.deepEqual(events,['pkg'])
    assert.deepEqual(lib.read(),[3,3,3])
    current=9
    assert.equal(lib.latest,9)
    assert.deepEqual(lib.read(),[9,9,9])
    assert.deepEqual(events,['pkg','n','d','n','n','n','d','n'])
  })

  test('a deferred import getter can throw and then recover, '+label,()=>{
    let first=true
    const lib=execute('import {x} from "pkg";export function read(){return {x}}',opts,()=>({
      get x(){if(first){first=false;throw new Error('not ready')}return 42},
    }))
    assert.throws(()=>lib.read(),/not ready/)
    assert.deepEqual(lib.read(),{x:42})
  })

  test('imported calls stay detached while namespace calls keep the receiver, '+label,()=>{
    const dep={n:2,method(){return this}, C:class{value=5}}
    const lib=execute('import * as ns from "pkg";import {method,C,n} from "pkg";export function read(n){return [method(),ns.method()===ns,ns.default===ns,new C().value,n]}; export function get(){return n}',opts,()=>dep)
    dep.C=class{value=8}
    dep.n=11
    assert.deepEqual(lib.read(4),[undefined,true,false,8,4])
    assert.equal(lib.get(),11)
  })

  test('scope bindings, direct eval and user-defined require stay local, '+label,()=>{
    const api=execute('import {n} from "pkg";const require=9; export function read(){return [eval("n"),require]}',opts,()=>({n:8}))
    assert.deepEqual(api.read(),[8,9])
    const dep={n:3}
    const current=execute('import {n} from "pkg";export function read(x=n){var n=4;return [x,n,((n)=>n)(5)]}',opts,()=>dep)
    dep.n=7
    assert.deepEqual(current.read(),[7,4,5])
  })
}

test('non-bundled CommonJS modules can read back through a star export cycle',()=>{
  const files={
    'app.ts':'import {f} from "./barrel";export const same=f()()===f',
    'barrel.ts':'export * from "./first"',
    'first.ts':'import {g} from "./second";export const f=()=>g',
    'second.ts':'import {f} from "./barrel";export const g=()=>f',
  }
  const result=buildSync({files,entryPoints:Object.keys(files),bundle:false,format:'cjs',outdir:'dist',write:false})
  const output=new Map(result.outputFiles.map(f=>['./'+f.path.split('/').at(-1).slice(0,-3),f.text]))
  const cache=new Map()
  function load(id){
    if(cache.has(id))return cache.get(id).exports
    assert.ok(output.has(id))
    const m={exports:{}}
    cache.set(id,m)
    Function('module','exports','require',output.get(id))(m,m.exports,load)
    return m.exports
  }
  assert.equal(load('./app').same,true)
  assert.equal(cache.size,4)
})

test('ES5 and JSX format conversion defer reads without depending on arrows',()=>{
  const dep={n:2}
  const js=transformSync('import {n} from "pkg";export function get(){return n}',{format:'cjs',target:'es5'}).code
  assert.doesNotMatch(js,/=>/)
  const m={exports:{}}
  Function('module','require',js)(m,()=>dep)
  const jsx=execute('import {n} from "pkg";const React={createElement:(_,p)=>p};export const get=()=> <a data={n}/>',{loader:'jsx',format:'cjs'},()=>dep)
  dep.n=8
  assert.equal(m.exports.get(),8)
  assert.deepEqual(jsx.get(),{data:8})
})

for(const minify of [true,false]){
  test('CommonJS replacement, receiver and wrapper identity in IIFE and ESM, minify='+minify,async()=>{
    for(const [src,expected] of [
      ['module.exports=123',123],
      ['exports.answer=42',{answer:42}],
      ['module.exports=[this===exports,module.exports===this]',[true,true]],
      ['module.exports=3;module={exports:2};exports.x=4',3],
      ['let exports=5;module.exports=exports',5],
      ['let module=6;exports.foo=module',{foo:6}],
      ['exports.n=1;return;exports.n=2',{n:1}],
    ]){
      const iife=transformSync(src,{format:'iife',globalName:'Test',minify}).code
      assert.deepEqual(Function(iife+';return Test')(),expected)
      const esm=transformSync(src,{format:'esm',minify}).code
      assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(esm))).default,expected)
    }
    const script='function local(module){return module.exports}let exports={};exports.x=4;globalThis.runProbe=local({exports:exports.x})'
    const esm=transformSync(script,{format:'esm',minify}).code
    assert.doesNotMatch(esm,/export default/)
    const scope={}
    Function('globalThis',esm)(scope)
    assert.equal(scope.runProbe,4)
    assert.throws(()=>transformSync('module.exports=1',{format:'esm',sourcemap:true}),/source positions|source maps/)
  })

  test('namespace getters preserve own names, default interop and identity, minify='+minify,()=>{
    for(const nodeMode of [false,true])for(const marker of [false,true]){
      const dep={__esModule:marker,default:'from ESM',count:1}
      Object.defineProperty(dep,'hidden',{value:9})
      const files={'package.json':nodeMode?'{"type":"module"}':'{}','main.js':'import def,* as ns from "pkg";export * as other from "pkg"; export {ns,def};'}
      const code=buildSync({files,bundle:false,entryPoints:['main.js'],format:'cjs',minify,write:false}).outputFiles[0].text
      const m={exports:{}},ids=[]
      Function('module','require',code)(m,name=>{ids.push(name);return dep})
      const {ns,other,def}=m.exports
      assert.deepEqual(ids,['pkg'])
      assert.equal(ns,other)
      assert.equal(def,nodeMode||!marker?dep:'from ESM')
      assert.equal(ns.default,def)
      dep.count=7
      assert.equal(ns.count,7)
      assert.equal(ns.hidden,9)
      assert.equal(Object.prototype.propertyIsEnumerable.call(ns,'hidden'),false)
    }
    const lib=execute('import def,* as ns from "pkg";export {def,ns}',{format:'cjs',sourcefile:'entry.mjs',minify},()=>({__esModule:true,n:4}))
    assert.equal(lib.def.n,4)
    assert.equal(lib.ns.default,lib.def)
    const primitive=execute('export * as ns from "number"',{format:'cjs',minify},()=>23)
    assert.equal(primitive.ns.default,23)
  })
}
