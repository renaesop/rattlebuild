import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function compile(source,files,options={}) {
  return buildSync({entryPoints:['app.js'],files:{'app.js':source,...files},
    bundle:true,write:false,format:'esm',...options})
}
const load=output=>import('data:text/javascript,'+encodeURIComponent(output.outputFiles[0].text))

test('named JSON imports keep object identity, exact keys and the final duplicate',async()=>{
  const source='import obj,{item,if as kw,"a-b" as both,__proto__ as own} from "./value.json";'+
    'export {obj,item,kw,both,own};export const required=require("./value.json")'
  const files={'value.json':'{"item":0,"\\u0069tem":{"n":4},"if":false,"a-b":3,"__proto__":{"q":2},"default":9}'}
  for(const minify of [false,true]){
    const result=compile(source,files,{minify})
    const m=await load(result)
    assert.deepEqual(result.warnings.map(w=>w.id),['duplicate-object-key'])
    assert.equal(m.obj,m.required)
    assert.equal(m.obj.item,m.item)
    assert.equal(m.obj.__proto__,m.own)
    assert.equal(Object.getPrototypeOf(m.obj),Object.prototype)
    assert.deepEqual([m.own,m.both,m.kw,m.obj.default],[{q:2},3,false,9])
    m.obj.item=5
    assert.deepEqual(m.item,{n:4})
  }
})

test('named JSON through export star removes unused members without decoding JS in the host',async()=>{
  const files={'barrel.js':'export * from "./v.json"',
    'v.json':'{"k":{"v":"\\u03c0"},"skip":"UNUSED_MARKER","other":{"k":42}}'}
  const output=compile('import {k} from "./barrel"; export const value=k.v',files)
  assert.doesNotMatch(output.outputFiles[0].text,/UNUSED_MARKER/)
  assert.equal((await load(output)).value,'π')
  assert.throws(()=>compile('import {v} from "./v.json";report(v)',files),/Missing export v/)
})

test('JSON module attributes override file loaders and expose only the default',async()=>{
  const files={'v.js':'{"answer":42}'}
  const m=await load(compile('import obj from "./v.js" with {type:"json"};'+
    'export {obj};export function later(){return import("./v.js",{with:{type:"json"}})}',files))
  const ns=await m.later()
  assert.deepEqual(Object.keys(ns),['default'])
  assert.equal(ns.default,m.obj)
  assert.deepEqual(ns.default,{answer:42})
  assert.throws(()=>compile('import {answer} from "./v.js" with {type:"json"};report(answer)',files),/Missing export answer/)
  assert.throws(()=>compile('import obj from "./v.js" with {type:"json"};report(obj)',{'v.js':'export default 1'}),/JSON|Unexpected/)
})

test('a dynamic import pattern carries the JSON attribute to every resolved file',async()=>{
  const m=await load(compile('export function read(name){return import("./items/"+name+".js",{with:{type:"json"}})}',
    {'items/a.js':'{"a":1}','items/b.js':'{"b":2}'}))
  assert.deepEqual(Object.keys(await m.read('a')),['default'])
  assert.deepEqual((await m.read('b')).default,{b:2})
  await assert.rejects(m.read('c'),/Module not found/)
})

test('text and bytes overrides keep distinct representations of the same file',async()=>{
  const m=await load(compile('import s from "./raw.js" with {type:"text"};'+
    'import b from "./raw.js" with {type:"bytes"};export {s,b}',{'raw.js':Uint8Array.of(239,187,191,97,0)}))
  assert.equal(m.s,'a\0')
  assert.ok(m.b instanceof Uint8Array)
  assert.deepEqual([...m.b],[239,187,191,97,0])
  const bytes=await load(compile('export {default as raw} from "./raw.dat" with {type:"bytes"}',
    {'raw.dat':Uint8Array.of(255,128)}))
  assert.deepEqual([...bytes.raw],[255,128])
})

test('unrecognized file attributes fail before evaluating ordinary JavaScript',()=>{
  const files={'v.js':'export default 1'}
  assert.throws(()=>compile('import v from "./v.js" with {type:"script"};report(v)',files),/type attribute of "script" is not supported/)
  assert.throws(()=>compile('import v from "./v.js" with {x:"text"};report(v)',files),/"x" attribute is not supported/)
})

test('non-bundled JSON and text entries default to CommonJS',()=>{
  for(const [name,source,expected] of [['a.json','{"a":4}','module.exports = { a: 4 };\n'],['a.txt','ok','module.exports = "ok";\n']]){
    const {outputFiles}=buildSync({entryPoints:[name],write:false,bundle:false,files:{[name]:source},loader:{'.txt':'text'}})
    assert.equal(outputFiles[0].text,expected)
  }
})

test('dynamic JSON namespaces keep literal keys without embedding HTML delimiters or line separators',async()=>{
  const files={'obj.json':'{"</script>":4,"\\u2028":1,"default":2,"":3,"inner":{"n":7},"\\ud800":8}'}
  const output=compile('export function read(){return import("./obj.json")}',files)
  const code=output.outputFiles[0].text
  assert.doesNotMatch(code,/<\/script|[\u2028\u2029]/i)
  const ns=await (await load(output)).read()
  assert.deepEqual([ns['</script>'],ns['\u2028'],ns.default.default,ns[''],ns.default['\ud800']],[4,1,2,3,8])
  assert.equal(ns.inner,ns.default.inner)
  assert.equal(Object.hasOwn(ns,'n'),false)
})

test('a shared JSON module can supply independent named and default entry graphs',async()=>{
  const result=buildSync({bundle:true,format:'esm',write:false,outdir:'dist',entryPoints:['a.js','b.js'],
    files:{'a.js':'export {n} from "./d.json"','b.js':'export {default as obj} from "./d.json"',
      'd.json':'{"n":7,"skip":"UNUSED_MARKER"}'}})
  const [a,b]=result.outputFiles
  assert.doesNotMatch(a.text,/UNUSED_MARKER/)
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(a.text))).n,7)
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(b.text))).obj,{n:7,skip:'UNUSED_MARKER'})
})
