import assert from 'node:assert/strict'
import {test} from 'node:test'
import {buildSync,printBundle} from '../index.mjs'

function compile(code,files={},extra={},emit=buildSync) {
  return emit({entryPoints:['main.js'],files:{'main.js':code,'plain.js':'','empty.mjs':'',...files},format:'esm',bundle:true,write:false,...extra})
}
function execute(r) {
  const events=[]
  Function('record',r.outputFiles[0].text)((...args)=>events.push(args))
  return events
}

test('empty scripts keep CommonJS defaults and closed ESMs have no default',()=>{
  const code='import * as one from "./plain";import * as two from "./empty.mjs";record(one.default,two.default,one.absent,two.absent)'
  assert.equal(compile(code,{}, {},printBundle).outputFiles[0].text,
    '// plain.js\nvar require_plain = __commonJS({\n  "plain.js"() {\n  }\n});\n\n// main.js\nvar one = __toESM(require_plain());\nrecord(one.default, void 0, void 0, void 0);\n')
  assert.deepEqual(execute(compile(code)),[[{},undefined,undefined,undefined]])
})

test('unused import projections preserve evaluation order and reference identity',()=>{
  const files={'plain.js':'record("start")'}
  const code='import one, {none} from "./plain";import * as two from "./plain";record(one===two.default,two.missing,none)'
  const output=compile(code,files)
  assert.deepEqual(execute(output),[['start'],[true,undefined,undefined]])
  assert.match(output.outputFiles[0].text,/void 0, void 0\)/)
  assert.deepEqual(execute(compile('import * as ns from "./plain"; record(ns, ns)',files))[0],['start'])
  const [,pair]=execute(compile('import * as ns from "./plain";record(ns,ns)',files))
  assert.equal(pair[0],pair[1])
})

test('a closed module projection cannot capture a shadowed local or erase a real export',()=>{
  const code='import * as lib from "./plain";import * as mod from "./empty.mjs";function f(lib){return lib.missing}record(lib.missing,mod.missing,f({missing:5}))'
  for(const minify of [false,true]){
    assert.deepEqual(execute(compile(code,{'plain.js':'exports.missing=2','empty.mjs':'export const missing=4'},{minify})),[[2,4,5]])
    assert.deepEqual(execute(compile(code,{'plain.js':'record("start")','empty.mjs':'record("middle")'},{minify})),[['start'],['middle'],[undefined,undefined,5]])
  }
})

test('a captured empty ES namespace is a module object and missing uses still fail when called',()=>{
  const r=compile('import * as p from "./plain";import * as m from "./empty.mjs";record(m,p.default)')
  const [[ns]]=execute(r)
  assert.equal(Object.getPrototypeOf(ns),null)
  assert.deepEqual(Object.keys(ns),[])
  assert.throws(()=>execute(compile('import * as p from "./plain"; p.missing()')),TypeError)
})

test('script imports are initialized before later bare dependencies, even when names repeat',()=>{
  const code='import * as box from "./first"; import * as next from "./second"; import "./nested"; record("entry",box.no,next.no)'
  const files={'first.js':'record("first")','second.js':'record("second")',
    'nested.js':'import * as box from "./second";record("nested",box.no)'}
  const out=compile(code,files)
  assert.deepEqual(execute(out),[['first'],['second'],['nested',undefined],['entry',undefined,undefined]])
  const order=compile('import "./nested";import * as box from "./first";record("entry",box.no)',files)
  assert.deepEqual(execute(order),[['second'],['nested',undefined],['first'],['entry',undefined]])
})

test('injecting a side-effect-only script twice does not create a namespace binding',()=>{
  const r=compile('',{'helper.js':'record(7)'},{inject:['./helper.js','./helper.js']})
  assert.equal(r.outputFiles[0].text,'// helper.js\nrecord(7);\n')
  assert.deepEqual(execute(r),[[7]])
})

test('a split shared namespace preserves its identity and absent members',async()=>{
  const files={
    'read.js':'import {read} from "./lib";export const result=read()',
    'next.js':'import {next} from "./lib";export const result=next()',
    'lib.js':'import * as ns from "./empty";export function read(){return [ns,ns.none]}export function next(){return [ns.none,ns]}',
    'empty.js':'import.meta',
  }
  const options={files,entryPoints:['read.js','next.js'],format:'esm',splitting:true,bundle:true,write:false,outdir:'out'}
  const shown=printBundle(options)
  const chunk=shown.outputFiles.find(f=>f.path.includes('chunk-'))
  assert.equal(chunk.text,'// empty.js\nvar empty_exports = {};\n\n// lib.js\nfunction read() {\n  return [empty_exports, void 0];\n}\nfunction next() {\n  return [void 0, empty_exports];\n}\n\nexport {\n  read,\n  next\n};\n')
  assert.equal(shown.warnings.length,1)
  for(const minifyWhitespace of [false,true]) {
    const output=buildSync({...options,minifyWhitespace})
    const shared=output.outputFiles.find(f=>f.path.includes('chunk-'))
    const mod=await import('data:text/javascript,'+encodeURIComponent(shared.text))
    const [a,x]=mod.read(),[y,b]=mod.next()
    assert.equal(a,b)
    assert.deepEqual([x,y],[undefined,undefined])
    assert.equal(Object.getPrototypeOf(a),null)
    assert.equal(Object.prototype.toString.call(a),'[object Module]')
    assert.equal(Reflect.set(a,'none',1),false)
  }
})
