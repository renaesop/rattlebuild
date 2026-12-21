import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function files(src,deps={},extra={}) {
  return buildSync({bundle:true,format:'esm',write:false,files:{'entry.js':src,...deps},
    entryPoints:['entry.js'],outdir:'out',...extra}).outputFiles
}
const code=(...args)=>files(...args).find(f=>f.path.endsWith('/entry.js')).text

test('a file import keeps query and fragment on each URL, but the asset is emitted once',()=>{
  const deps={'icon.bin':new Uint8Array([0,1,255])}
  const src='import a from "./icon.bin?v=1";import b from "./icon.bin#dark";report(a,b)'
  for(const format of ['esm','iife','cjs']){
    const out=files(src,deps,{format,loader:{'.bin':'file'},assetNames:'images/[name]'})
    assert.equal(out.length,2)
    assert.deepEqual([...out.find(f=>f.path.endsWith('icon.bin')).contents],[0,1,255])
    const js=out.find(f=>f.path.endsWith('.js')).text
    const seen=[]
    Function('report',js)((...args)=>seen.push(args))
    assert.deepEqual(seen,[['./images/icon.bin?v=1','./images/icon.bin#dark']])
    assert.doesNotMatch(js,/__rb\d+_/)
  }
})

test('file URLs are resolved per entry and also retain suffixes in a wrapped graph',async()=>{
  const dep={'asset.bin':'xx'}
  const opts={loader:{'.bin':'file'},assetNames:'[name]',publicPath:'/cdn'}
  const js=code('export default require("./asset.bin?v=1#v")',dep,opts)
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(js))).default,'/cdn/asset.bin?v=1#v')
})

test('text imports strip one byte order mark and emit collision-free bindings',()=>{
  const js=code('import left from "./dir/a.txt";import right from "./two/a.txt";report(left,right,a_default)',
    {'dir/a.txt':'\uFEFFalpha','two/a.txt':'\uFEFF\uFEFFbeta\uFEFF'},{loader:{'.txt':'text'}})
  const values=[]
  Function('report','a_default',js)((...v)=>values.push(v),7)
  assert.deepEqual(values,[['alpha','\uFEFFbeta\uFEFF',7]])
  assert.match(js,/var a_default2 = "alpha";/)
  assert.match(js,/var a_default3 = /)
})

test('single static data modules preserve aliases, distinct attributes, and prototype keys',async()=>{
  const source='import a from "./info.json";import b from "./info.json";import c from "./info.json" with {type:"json"};export {a,b,c}'
  const deps={'info.json':'{"__proto__":7,"key":42}'}
  for(const minify of [false,true]){
    const js=code(source,deps,{minify})
    assert.doesNotMatch(js,/__rb\d+_/)
    const {a,b,c}=await import('data:text/javascript,'+encodeURIComponent(js))
    assert.equal(a,b)
    assert.notEqual(a,c)
    assert.equal(Object.getPrototypeOf(a),Object.prototype)
    assert.equal(a.__proto__,7)
    assert.equal(a.key,42)
  }
})

test('static default re-exports use path names, including index directories',async()=>{
  const js=code('export {default as alpha} from "./pkg";export {default as beta} from "./lib"',
    {'pkg/index.js':'export default "a"','lib.js':'export default "b"'})
  assert.equal(js,'// pkg/index.js\nvar pkg_default = "a";\n\n// lib.js\nvar lib_default = "b";\nexport {\n  pkg_default as alpha,\n  lib_default as beta\n};\n')
  const api=await import('data:text/javascript,'+encodeURIComponent(js))
  assert.deepEqual([api.alpha,api.beta],['a','b'])
})

test('strict ESM entries cannot make isolated script dependencies strict',()=>{
  for(const format of ['iife','cjs'])for(const minify of [false,true]){
    const source='import "./sloppy";import "./strict"; report((function(){return this})())'
    const deps={
      'sloppy.js':'report((function(){return this===globalThis})());frozen.key=2',
      'strict.js':'"use strict";report((function(){return this})())',
    }
    const js=code(source,deps,{format,minify})
    const seen=[]
    Function('report','frozen',js)(v=>seen.push(v),Object.freeze({key:1}))
    assert.deepEqual(seen,[true,undefined,undefined])
    const strict=code('import "./strict"',{'strict.js':'"use strict";frozen.key=2'},{format,minify})
    assert.throws(()=>Function('frozen',strict)(Object.freeze({key:1})),TypeError)
  }
})

test('a local cannot capture an imported default inside a nested function',async()=>{
  const js=code('import v from "./v.txt";export function read(v_default){return [v,v_default]}',
    {'v.txt':'data'},{loader:{'.txt':'text'}})
  const m=await import('data:text/javascript,'+encodeURIComponent(js))
  assert.deepEqual(m.read(8),['data',8])
  assert.throws(()=>code('import {x} from "./v.txt";report(x)',{'v.txt':'text'},{loader:{'.txt':'text'}}),/Missing export/)
})

test('an index module above the entry does not disclose the name of its containing directory',()=>{
  const opts={entryPoints:['outer/test/entry.js'],files:{
    'outer/test/entry.js':'import key from ".."; report(key)',
    'outer/index.js':'export default 456'
  }}
  const js=code('',{},opts)
  assert.match(js,/var index_default = 456;/)
  assert.doesNotMatch(js,/outer_default/)
  assert.match(code('',{},{...opts,outbase:'.'}),/var outer_default = 456;/)
})

test('JavaScript data URLs encode reserved bytes, choose the shorter form and preserve invalid UTF-8',()=>{
  const loader={'.txt':'dataurl','.svg':'dataurl','.wasm':'dataurl'}
  const deps={'line.txt':'alphabetic %3F?#\t\r\n ','binary.txt':Uint8Array.of(255),'tab.txt':'\t\t\t\t\t',
    'icon.svg':'<svg/>','module.wasm':Uint8Array.of(0,97,115,109)}
  const js=code('import a from "./line.txt";import b from "./binary.txt";import c from "./tab.txt";'+
    'import d from "./icon.svg";import e from "./module.wasm";report(a,b,c,d,e)',deps,{loader})
  const values=[]
  Function('report',js)((...v)=>values.push(...v))
  assert.deepEqual(values,['data:text/plain;charset=utf-8,alphabetic %253F?%23%09%0D%0A%20',
    'data:text/plain;charset=utf-8;base64,/w==','data:text/plain;charset=utf-8;base64,CQkJCQk=',
    'data:image/svg+xml,<svg/>','data:application/wasm,\0asm'])
})

test('CommonJS exports are the receiver and an authored use strict directive remains effective',()=>{
  for(const format of ['cjs','iife']) {
    const deps={'side.js':'"use strict";report(this===exports,(function(){return this})()); module.exports=17'}
    const js=code('import "./side";report(require("./side"))',deps,{format})
    const seen=[]
    Function('report',js)((...values)=>seen.push(values))
    assert.deepEqual(seen,[[true,undefined],[17]])
  }
})

test('a data URL imported through a CommonJS wrapper has an inert script delimiter',()=>{
  const js=code('report(require("./x.txt"))',{'x.txt':'</script>'},{format:'iife',loader:{'.txt':'dataurl'}})
  assert.doesNotMatch(js,/<\/script/i)
  const seen=[]
  Function('report',js)(value=>seen.push(value))
  assert.deepEqual(seen,['data:text/plain;charset=utf-8,</script>'])
})
