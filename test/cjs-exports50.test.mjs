import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SourceMap} from 'node:module'
import {pathToFileURL} from 'node:url'
import {transformSync,buildSync,printBundle} from '../index.mjs'

function emit(entry,options={},files={},build=buildSync){
  return build({entryPoints:['entry.js'],files:{'entry.js':entry,...files},bundle:true,
    write:false,format:'cjs',...options}).outputFiles[0].text
}
function load(text,require){
  const mod={exports:{}}
  Function('module','exports','require',text)(mod,mod.exports,require)
  return mod.exports
}
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'rattlebuild-exports-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return (name,text)=>{
    const file=join(dir,name)
    writeFileSync(file,text)
    return pathToFileURL(file).href
  }
}

test('Node can import named CommonJS exports while the default object keeps live bindings',async t=>{
  const write=fixture(t)
  let id=0
  for(const options of [{},{minify:true},{metafile:true},{sourcemap:'inline'},{target:'es5'}]){
    const name='out'+(id++)+'.cjs'
    const code=emit('export var n=4;export {n as alias};export function inc(){n++};export default 9',{platform:'node',...options})
    write(name,code)
    const view=await import(write(name+'.mjs','import api,{n,inc,alias} from "./'+name+'";inc();export const values=[n,alias,api.n,api.alias,api.default]'))
    assert.deepEqual(view.values,[4,4,5,5,9])
  }
})

test('a reentrant require observes the ES entry before a dependency initializes',async t=>{
  const write=fixture(t)
  write('probe.cjs','const entry=require("./app.cjs");let error;try{entry.value}catch(e){error=e.name}module.exports=[Object.keys(entry),error,entry.read()]')
  const code=emit('import "./probe.cjs";export let value=8;export function read(){return 2}',
    {platform:'node',external:['./probe.cjs'],outfile:'app.cjs'})
  const url=write('app.cjs',code)
  const mod=await import(url)
  const probe=await import(new URL('./probe.cjs',url))
  assert.deepEqual(probe.default,[['read','value'],'ReferenceError',2])
  assert.equal(mod.value,8)
})

test('the raw CommonJS printer places sorted getters before the module body and emits valid Node annotations',()=>{
  const entry='let foo,bar,baz;export {foo,bar as if,baz as "..."}'
  const code=emit(entry,{platform:'node'},{},printBundle)
  assert.equal(code,'// entry.js\nvar entry_exports = {};\n__export(entry_exports, {\n  "...": () => baz,\n  foo: () => foo,\n  if: () => bar\n});\nmodule.exports = __toCommonJS(entry_exports);\nvar foo;\nvar bar;\nvar baz;\n// Annotate the CommonJS export names for ESM import in node:\n0 && (module.exports = {\n  "...": null,\n  foo,\n  if: null\n});\n')
  const output=emit('const x=2;export {x as "a-b",x as if,x as "a b",x as __proto__,x as default}',{platform:'node'})
  const api=load(output)
  assert.deepEqual([api['a-b'],api.if,api['a b'],api.__proto__,api.default],[2,2,2,2,2])
  assert.doesNotMatch(emit(entry),/Annotate the CommonJS/)
  assert.doesNotMatch(emit('export default 42',{platform:'node'}),/Annotate the CommonJS/)
})

test('self namespaces are distinct from the public object unless they are an explicit alias',()=>{
  const src='export let x=1;export function next(){x++}'
  for(const minify of [false,true]){
    const direct=load(emit(src+';export * as view from "./entry"',{minify}))
    assert.equal(direct.view,direct)
    const text=emit('import * as ns from "./entry";'+src+';export function get(){return ns}',{minify})
    const api=load(text)
    const ns=api.get()
    assert.notEqual(api,ns)
    assert.equal('__esModule' in ns,false)
    assert.equal(Object.isExtensible(ns),false)
    api.next()
    assert.equal(ns.x,2)
    assert.equal(api.__esModule,true)
  }
  assert.equal(emit('export let x=1;export * as view from "./entry"',{},{},printBundle),
    '// entry.js\nvar entry_exports = {};\n__export(entry_exports, {\n  view: () => entry_exports,\n  x: () => x\n});\nmodule.exports = __toCommonJS(entry_exports);\nvar x = 1;\n')
})

test('the host exports fallback and generated helper names keep live values',()=>{
  const src='export var entry_exports=1;export var __export=2;export var __toCommonJS=3;export function step(){entry_exports++}'
  for(const opt of [{},{minify:true},{target:'es5'}]){
    const code=emit(src,opt)
    const exports={}
    Function('exports',code)(exports)
    exports.step()
    assert.deepEqual([exports.entry_exports,exports.__export,exports.__toCommonJS],[2,2,3])
    assert.equal(Object.getOwnPropertyDescriptor(exports,'__esModule').enumerable,false)
    const again=load(code)
    assert.equal(again.entry_exports,1)
  }
  assert.throws(()=>load(emit('export const a=b;export let b=1')),ReferenceError)
  const immutable='export const state=1;export function write(){state=2}'
  assert.throws(()=>emit(immutable),/Cannot assign to "state" because it is a constant/)
  assert.throws(()=>load(transformSync(immutable,{format:'cjs'}).code).write(),TypeError)
})

test('external star forwarding is lazy, ordered and skips the default and host marker',()=>{
  const src='export * from "one";export * from "./values";export * from "two"'
  const files={'values.js':'record("local");export const local=42'}
  for(const minify of [false,true]){
    const order=[]
    const text=emit(src,{external:['one','two'],platform:'node',minify},files)
    const one={default:9,__esModule:false,local:4,shared:'a',get answer(){order.push('get');return 7}}
    const two={shared:'b',other:12}
    const module={exports:{}}
    Function('module','record','require',text)(module,v=>order.push(v),name=>{order.push(name);return name==='one'?one:two})
    assert.deepEqual(order,['one','local','two'])
    assert.equal(module.exports.local,42)
    assert.equal(module.exports.shared,'a')
    assert.equal(module.exports.other,12)
    assert.equal(Object.hasOwn(module.exports,'default'),false)
    assert.equal(module.exports.__esModule,true)
    assert.equal(module.exports.answer,7)
    assert.deepEqual(order,['one','local','two','get'])
    two.other=17
    assert.equal(module.exports.other,17)
  }
  assert.equal(emit('export * from "one"',{external:['one']},{},printBundle),
    '// entry.js\nvar entry_exports = {};\nmodule.exports = __toCommonJS(entry_exports);\n__reExport(entry_exports, require("one"), module.exports);\n')
})

test('external named re-exports use one load per dependency and avoid eager property reads',()=>{
  const entry='export {default as thing,n as count} from "one";export * as api from "two"'
  for(const minify of [false,true]){
    const calls=[]
    const one={get n(){calls.push('get');return 5}}
    const two={v:4}
    const code=emit(entry,{external:['one','two'],minify})
    const api=load(code,name=>{calls.push(name);return name==='one'?one:two})
    assert.deepEqual(calls,['one','two'])
    assert.equal(api.thing,one)
    assert.equal(api.api.default,two)
    two.v=6
    assert.equal(api.api.v,6)
    assert.equal(api.count,5)
    assert.deepEqual(calls,['one','two','get'])
    const error=new Error('missing')
    assert.throws(()=>load(code,()=>{throw error}),e=>e===error)
  }
  const output=emit('export * as api from "two"',{external:['two']},{},printBundle)
  assert.equal(output,'// entry.js\nvar entry_exports = {};\n__export(entry_exports, {\n  api: () => api\n});\nmodule.exports = __toCommonJS(entry_exports);\nvar api = __toESM(require("two"));\n')
})

test('built-in modules remain reachable through export stars without side effects',()=>{
  for(const format of ['cjs','esm']){
    const code=emit('export * from "fs";export const value=42',{format,platform:'node'})
    if(format==='esm')assert.match(code,/export \* from "fs";/)
    else {
      const imports=[]
      const api=load(code,key=>{imports.push(key);return {readFile:1,default:2}})
      assert.equal(api.readFile,1)
      assert.equal(api.value,42)
      assert.equal('default' in api,false)
      assert.deepEqual(imports,['fs'])
    }
  }
  assert.doesNotMatch(emit('import "fs";export const x=1',{platform:'node'}),/require\("fs"\)/)
})

test('an external star in a nested namespace does not publish its fields on the entry',()=>{
  const entry='export * from "a";export * as inner from "./inner"'
  const opts={external:['a','b']}
  const files={'inner.js':'export * from "b"'}
  const printed=emit(entry,opts,files,printBundle)
  assert.match(printed,/__reExport\(inner_exports, require\("b"\)\);/)
  const a={x:3},b={y:5,default:13}
  const api=load(emit(entry,opts,files),key=>key==='a'?a:b)
  assert.deepEqual(Object.keys(api).sort(),['inner','x'])
  assert.deepEqual(Object.keys(api.inner),['y'])
  assert.equal(Object.isExtensible(api.inner),false)
  assert.equal(Reflect.set(api.inner,'y',12),false)
  b.y=8
  assert.equal(api.inner.y,8)
})

test('Node does not detect writes through a local exports parameter as public bindings',async t=>{
  const write=fixture(t)
  const entry='export function f(exports){exports.privateKey=7;return {exports}}'
  const code=emit(entry,{platform:'node'})
  const api=await import(write('local.cjs',code))
  assert.equal('privateKey' in api,false)
  const target={}
  assert.equal(api.f(target).exports,target)
  assert.equal(target.privateKey,7)
  const shadow=emit('export function f(exports,exports2){exports.key=exports2;return [exports.key,exports2]}',{platform:'node'})
  assert.deepEqual(load(shadow).f({},4),[4,4])
})

test('export stars omit unreferenced primitive defaults and keep effectful defaults',()=>{
  for(const value of ['"unused"','32','false','null']){
    const deps={'s.js':'export default '+value+';export let v=3'}
    const code=emit('export * from "./s"',{},deps)
    assert.doesNotMatch(code,/s_default/)
    assert.deepEqual(Object.keys(load(code)),['v'])
    assert.equal(load(emit('export {default as selected} from "./s"',{},deps)).selected,
      ({'"unused"':'unused','32':32,false:false,null:null})[value])
  }
  const side=emit('export * from "./s"',{},{'s.js':'export default touch();export var n=1'})
  let count=0
  Function('module','touch',side)({exports:{}},()=>count++)
  assert.equal(count,1)
})

test('reserved export names cannot be used as generated lexical bindings',()=>{
  for(const key of ['default','if','class','arguments','eval','require','module','exports','__proto__']){
    const code=emit('export * as '+key+' from "pkg"',{external:['pkg'],platform:'node'})
    assert.equal(load(code,()=>({answer:42}))[key].answer,42)
  }
})

test('multiple ways to re-export one external module share the original instance',()=>{
  const star='export * from "pkg";'
  const direct='export {default as through} from "pkg";'
  for(const source of [star+direct,direct+star,star+star+direct]){
    for(const minify of [false,true]){
      const code=emit(source,{external:['pkg'],minify})
      const values=[]
      const api=load(code,()=>{const value={k:7};values.push(value);return value})
      assert.equal(values.length,1)
      assert.equal(api.through,values[0])
      values[0].k=8
      assert.equal(api.k,8)
      assert.equal(Object.hasOwn(api,'default'),false)
    }
  }
})

test('ES5 default bindings preserve source-map columns without lowering authored const declarations',()=>{
  const source='var __rb_default = 3;\r\nexport default 98765;\r\nexport function get(){return __rb_default}'
  const files={'values.js':source}
  for(const minifyWhitespace of [true,false])for(const target of ['es5','esnext']){
    const options={target,minifyWhitespace,sourcemap:'inline',platform:'node',outfile:'out.cjs'}
    const code=emit('export {default as selected,get} from "./values"',options,files)
    const api=load(code)
    assert.deepEqual([api.selected,api.get()],[98765,3])
    if(target==='es5')assert.doesNotMatch(code,/\bconst\b|=>/)
    const map=JSON.parse(Buffer.from(code.split('base64,').at(-1),'base64').toString('utf8'))
    const lines=code.slice(0,code.indexOf('98765')).split('\n')
    const pos=new SourceMap(map).findEntry(lines.length-1,lines.at(-1).length)
    assert.deepEqual([pos.originalSource,pos.originalLine,pos.originalColumn],['values.js',1,15])
  }
  assert.throws(()=>emit('export const n=3',{target:'es5',sourcemap:'inline'}),/Transforming const/)
})
