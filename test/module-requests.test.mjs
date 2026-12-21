import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from '../index.mjs'

async function requests(contents,loader='js',seen=[]) {
  const { outputFiles }=await build({
    stdin:{ contents,loader,resolveDir:'/virtual' },bundle:true,write:false,format:'cjs',
    plugins:[{
      name:'fixture',
      setup(api) {
        api.onResolve({filter:/.*/},args=>{
          seen.push([args.path,args.kind,{...args.with}])
          return {path:args.path,namespace:'fixture'}
        })
        api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export default 42'}))
      }
    }]
  })
  return { seen,code:outputFiles[0].text }
}

test('static imports and re-exports decode strings and keep each attribute inside its request', async()=>{
  const {seen}=await requests(String.raw`
    import 'plain'
    import value from 'space\x20and\nE injected data?#' with {
      "a\nI other": "\uD83D\uDE80", __proto__: "own", type:"\x74ext"
    }
    export { default as other } from 'other' with { type:'second' }
    console.log(value)
  `)
  assert.deepEqual(seen,[
    ['plain','import-statement',{}],
    ['space and\nE injected data?#','import-statement',{'a\nI other':'🚀',['__proto__']:'own',type:'text'}],
    ['other','import-statement',{type:'second'}]
  ])
})

test('literal call requests carry distinct resolver kinds and stay lazy', async()=>{
  const {seen,code}=await requests(`
    const __rb_request0 = 5
    module.exports = [
      () => require('one').default + __rb_request0,
      () => require.resolve('two'),
      () => import('three',{with:{answer:'yes'}}),
    ]
  `)
  assert.deepEqual(seen,[
    ['one','require-call',{}],['two','require-resolve',{}],['three','dynamic-import',{answer:'yes'}]
  ])
  const mod={exports:{}}
  Function('module','exports',code)(mod,mod.exports)
  assert.equal(mod.exports[0](),47)
  assert.equal((await mod.exports[2]()).default,42)
})

test('only unshadowed require expressions request modules', async()=>{
  const {seen}=await requests(`
    const text="require('text')"
    // require('comment')
    obj.require('method')
    obj.require.resolve('method2')
    const a=require=>require('arrow')
    function f({load:require}){return require.resolve('parameter')}
    function g(){require('hoist');if(x){var require}}
    function h(a=require('default')){var require}
    { const {require}=load; require('block') }
    try{}catch(require){require('caught')}
    for(const require of loaders)require('loop')
    require('real')
  `)
  assert.deepEqual(seen,[['default','require-call',{}],['real','require-call',{}]])
})

test('TS import assignments resolve only runtime dependencies',async()=>{
  const {seen}=await requests(`
    import type T = require('type')
    import type {require} from 'typing'
    import mod = require('runtime')
    export const value:T = mod.default
  `,'ts')
  assert.deepEqual(seen,[['runtime','require-call',{}]])
})

test('duplicate decoded attributes fail before invoking plugins',async()=>{
  const seen=[]
  await assert.rejects(requests(String.raw`import 'bad' with {type:'a','t\x79pe':'b'}`,'js',seen),/Duplicate import attribute/)
  assert.deepEqual(seen,[])
})

test('escaped attribute keys and folded literal requests use their full value',async()=>{
  const {seen}=await requests([
    String.raw`import 'a' with {'\uD83D\uDE80':'yes', '\q':'ok'}`,
    "require('par'+'ts')",
    'require(`tick`)'
  ].join('\n'))
  assert.deepEqual(seen,[
    ['a','import-statement',{'🚀':'yes',q:'ok'}],
    ['parts','require-call',{}],
    ['tick','require-call',{}]
  ])
})

test('invalid import calls cannot start resolution', async()=>{
  for (const source of ["import()","import(...args)","import('p',{},3)","new import('x')"]) {
    const seen=[]
    await assert.rejects(requests(source,'js',seen),/import|argument|expected/i)
    assert.deepEqual(seen,[])
  }
})

test('prototype setters in dynamic import options are not attributes', async()=>{
  const {seen}=await requests("import('x',{with:{__proto__:'ignored', actual:'value'}})")
  assert.deepEqual(seen,[['x','dynamic-import',{actual:'value'}]])
})

test('an ESM bundle keeps import.meta.url while loading an external through a virtual module', async()=>{
  const fixture = {
    name:'bridge',
    setup(api) {
      api.onResolve({filter:/^bridge$/},()=>({path:'bridge',namespace:'fixture'}))
      api.onResolve({filter:/^node:path$/,namespace:'fixture'},()=>({path:'node:path',external:true}))
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({
        contents:'import * as path from "node:path"; module.exports = path'
      }))
    }
  }
  for(const minify of [false,true]){
    const {outputFiles:[file]}=await build({
      stdin:{contents:'const p = require("bridge"); export default [p.posix.basename("/dir/test.js"),import.meta.url]'},
      bundle:true,write:false,format:'esm',plugins:[fixture],minify
    })
    assert.match(file.text,/import\.meta\.url/)
    const url='data:text/javascript,'+encodeURIComponent(file.text)
    assert.deepEqual((await import(url)).default,['test.js',url])
  }
})

test('only an actual import.meta expression requires ESM output', async()=>{
  for(const format of ['cjs','iife']){
    const compile=contents=>build({
      stdin:{contents},bundle:true,write:false,format,plugins:[]
    })
    await assert.rejects(compile('function get(){return import.meta.url} get()'),/import\.meta.*esm/i)
    const {outputFiles:[file]}=await compile('console.log("import.meta", obj.import.meta)')
    assert.match(file.text,/obj\.import\.meta/)
  }
})
