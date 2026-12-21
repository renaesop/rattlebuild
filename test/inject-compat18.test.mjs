import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {build, buildSync} from '../index.mjs'

function emit(source, providers, options={}) {
  return buildSync({files:{'entry.js':source,...providers}, entryPoints:['entry.js'],
    inject:Object.keys(providers).map(key=>'./'+key), bundle:false,write:false,...options}).outputFiles[0].text
}

test('virtual inject passes the ordinary resolve/load hooks and preserves a literal',async()=>{
  const calls=[]
  const result=await build({stdin:{contents:'capture(color)'},inject:['palette'],write:false,
    plugins:[{name:'palette', setup(api){
      api.onResolve({filter:/^palette$/},args=>{
        calls.push([args.kind,args.path,args.importer])
        return {namespace:'swatch',path:'color',pluginData:17}
      })
      api.onLoad({filter:/.*/,namespace:'swatch'},args=>{
        calls.push([args.namespace,args.path,args.pluginData])
        return {contents:"export let color='purple'"}
      })
    }}]})
  assert.deepEqual(calls,[['entry-point','palette',''],['swatch','color',17]])
  assert.equal(result.outputFiles[0].text,'var color2 = "purple";\ncapture(color2);\n')
})

test('bundled inject supplies default export calculation',()=>{
  const out=emit('export default count * 9 + 5',{'value.js':'export let count=7'},{bundle:true,format:'cjs'})
  const module={exports:{}}
  Function('module',out)(module)
  assert.equal(module.exports.default,68)
})

for(const bundle of [false,true]) {
  test('minified dotted inject respects locally shadowed bases, bundle='+bundle,()=>{
    const out=emit('function low(){return Math.min(2,5)} function test(Math){return Math.min(2,5)} capture(low(),test({min:()=>8}))',
      {'min.js':'let replacement=Math.max;export {replacement as "Math.min"}'},{minify:true,bundle})
    let seen
    Function('capture',out)((...args)=>seen=args)
    assert.deepEqual(seen,[5,8])
  })

  test('inject avoids generated collisions and respects hoisting and shorthand, bundle='+bundle,()=>{
    const out=emit('const count2=2;function f(count3){return {count,count2,count3}} function g(){return count;var count} capture(f(3),g(),(count=>count)(8))',
      {'value.js':'export let count=1'},{bundle})
    let seen
    Function('capture',out)((...args)=>seen=args)
    assert.deepEqual(seen,[{count:1,count2:2,count3:3},undefined,8])
  })

  test('inject runs providers once in order and follows live bindings, bundle='+bundle,()=>{
    const out=emit('capture(count);inc();capture(count)',
      {'state.js':"capture('start');export let count=1;export function inc(){count++}",'side.js':"capture('side')"},{bundle,inject:['./state.js','./side.js','./state.js']})
    const seen=[]
    Function('capture',out)(value=>seen.push(value))
    assert.deepEqual(seen,['start','side',1,2])
  })
}

test('inject reports load failures',async()=>{
  await assert.rejects(build({stdin:{contents:'capture(a)'},inject:['missing'],write:false,plugins:[{
    name:'broken',setup(api){
      api.onResolve({filter:/^missing$/},()=>({namespace:'missing',path:'provider'}))
      api.onLoad({namespace:'missing',filter:/.*/},()=>({errors:[{text:'unavailable injection'}]}))
    }
  }]}),/unavailable injection/)
})

for(const bundle of [false,true]) {
  test('define wins ties and can reference an injected dotted name, bundle='+bundle,()=>{
    const out=emit('capture(replaced,alias,api.fn(),(api=>api.fn())({fn:()=>99}))',
      {'provider.js':'export let replaced=0;let v=7;function f(){return this===undefined}export {v as "mod.value",f as "api.fn"}'},
      {define:{replaced:'22',alias:'mod.value'},minify:true,bundle})
    let seen
    Function('capture',out)((...args)=>seen=args)
    assert.deepEqual(seen,[22,7,true,99])
  })

  test('injected bindings are read-only, their objects are mutable, bundle='+bundle,()=>{
    const providers={'provider.js':'export const obj={};let label=0;export {label as "obj.label"}'}
    for(const source of ['obj = 2','(obj) = 2','obj++','[obj] = list','obj.label = 3','++obj["label"]','other = 1']) {
      assert.throws(()=>emit(source,providers,{bundle,define:{other:'obj.label'}}),/Cannot assign to "obj(?:\.label)?" because it's an import from an injected file/)
    }
    const out=emit('(obj).count=1; ((obj))["count"]++; capture(obj.count, (obj=>++obj)(3))',providers,{bundle})
    let seen
    Function('capture',out)((...args)=>seen=args)
    assert.deepEqual(seen,[2,4])
  })

  test('later declarations, collisions and duplicate exports, bundle='+bundle,()=>{
    const out=emit('const \\u0076alue2=5; capture(value, value2, late()); function late(){ return value; var value; }',
      {'a.js':'export let value=6','b.js':'export let value=7'},{bundle})
    let seen
    Function('capture',out)((...args)=>seen=args)
    assert.deepEqual(seen,[6,5,undefined])
  })
}

test('injection reaches ordinary dependencies without overriding local imports',()=>{
  const out=emit('import {value} from "./dep.js"; capture(value, result)',
    {'injected.js':'capture("inject"); export let value=10;export let result=4',
     'dep.js':'capture("dep",result);export let value=8'},
    {bundle:true,inject:['./injected.js']})
  const seen=[]
  Function('capture',out)((...args)=>seen.push(args))
  assert.deepEqual(seen,[['inject'],['dep',4],[8,4]])
})

test('injected import path list is captured before plugins run',async()=>{
  const inject=['v']
  const pending=build({stdin:{contents:'capture(value)'},inject,write:false,plugins:[{
    name:'virtual',setup(api) {
      api.onResolve({filter:/^v$/},args=>{
        assert.equal(args.namespace,'')
        return {path:'shim',namespace:'sample'}
      })
      api.onLoad({filter:/.*/,namespace:'sample'},()=>({contents:'export const value=5'}))
    }
  }]})
  inject[0]='other'
  assert.equal((await pending).outputFiles[0].text,'var value2 = 5;\ncapture(value2);\n')
})

test('file providers run through the disk build and a failed rebuild leaves the previous output intact',async t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'rb-inject-')))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const input=path.join(dir,'entry.js'), provider=path.join(dir,'provider.js'), outfile=path.join(dir,'out.cjs')
  fs.writeFileSync(input,'export default base * 10 + 4')
  fs.writeFileSync(provider,'export let base=123')
  const options={entryPoints:[input],inject:[provider],bundle:true,format:'cjs',outfile}
  await build(options)
  const module={exports:{}}
  const original=fs.readFileSync(outfile,'utf8')
  Function('module',original)(module)
  assert.equal(module.exports.default,1234)
  fs.writeFileSync(provider,'export let base=')
  await assert.rejects(build(options))
  assert.equal(fs.readFileSync(outfile,'utf8'),original)
  fs.writeFileSync(input,'function pick(){return Math.min(4,3)}')
  fs.writeFileSync(provider,'let fn=Math.min;export {fn as "Math.min"}')
  const result=await build({entryPoints:[input],inject:[provider],minify:true,write:false})
  assert.equal(Function(result.outputFiles[0].text+'\nreturn pick()')(),3)
})

test('invalid, missing and external inject paths fail cleanly',async()=>{
  for(const inject of ['p',null,[''],['a\0b'],[42]]) {
    assert.throws(()=>buildSync({stdin:{contents:''},inject,write:false}),/inject/)
  }
  assert.throws(()=>emit('capture(missing)',{},{inject:['./missing.js']}),/Could not resolve/)
  await assert.rejects(build({stdin:{contents:''},inject:['e'],write:false,plugins:[{
    name:'external',setup(api){api.onResolve({filter:/^e$/},()=>({external:true}))}
  }]}),/The injected path "e" cannot be marked as external/)
})

test('live reads preserve function and constructor call semantics through an injected namespace',()=>{
  for (const bundle of [false,true]) {
    const out=emit('const __inject2=11; capture(new Example(4).n,fn(),__inject2)',
      {'shim.js':'export class Example { constructor(n){this.n=n} } export function fn(){return this===undefined}'},
      {minify:true,bundle})
    let seen
    Function('capture',out)((...args)=>seen=args)
    assert.deepEqual(seen,[4,true,11])
  }
})
