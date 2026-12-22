import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

function options(entry,files,format='esm') {
  return {entryPoints:['entry.js'],files:{'entry.js':entry,...files},format,bundle:true,write:false}
}
function execute(setup,track=()=>{}) {
  const code=buildSync(setup).outputFiles[0].text
  let api
  Function('send','track',code)(value=>{api=value},track)
  return {code,api}
}

test('one table per operation and pattern, with a fresh argument evaluation per use',async()=>{
  const setup=options('send({get:x=>require("./lib/"+x+".js"),read:f=>import("./lib/"+f()+".js"),'+
    'again:f=>import(\x60./lib/\x24{f()}.js\x60),direct:()=>import("./lib/nested/x.js")})',
    {'lib/nested/x.js':'track("x");module.exports=0','lib/y.js':'track("y");module.exports=0'})
  const events=[]
  const {code,api}=execute(setup,v=>events.push(v))
  const printed=printBundle(setup).outputFiles[0].text
  for(const source of [code,printed]){
    assert.equal(source.split('var globRequire_lib_js = __glob({').length,2)
    assert.equal(source.split('var globImport_lib_js = __glob({').length,2)
    assert.ok(source.includes('// import("./lib/**/*.js") in entry.js\n'))
    assert.ok(source.includes('"./lib/nested/x.js": () => require_x()'))
  }
  let count=0
  const next=()=>{count++;return 'nested/x'}
  const p=api.read(next),q=api.again(next)
  assert.equal(count,2)
  assert.notEqual(p,q)
  assert.deepEqual(events,[])
  assert.equal(api.get('nested/x'),0)
  const first=await p
  assert.equal(first,await q)
  assert.equal(first,await api.direct())
  assert.equal(first.default,0)
  assert.notEqual(first,await api.read(()=>'y'))
  assert.deepEqual(events,['x','y'])
  assert.throws(()=>api.get('z'),/Module not found in bundle: \.\/lib\/z\.js/)
  await assert.rejects(api.again(()=>'z'),/Module not found in bundle: \.\/lib\/z\.js/)
  assert.throws(()=>api.read(()=>{throw Error("argument")}),/argument/)
})

test('literal imports defer evaluation, retry a failed factory and cache a successful namespace',async()=>{
  const setup=options('send([()=>import("./item"),()=>import(\x60./item\x60)])',
    {'item.js':'track();exports.value=42'},'iife')
  let calls=0
  const {code,api:[a,b]}=execute(setup,()=>{if(++calls===1)throw Error('once')})
  assert.match(code,/var require_item = __commonJS\(/)
  const first=a()
  assert.equal(calls,0)
  await assert.rejects(first,/once/)
  const ok=await b()
  assert.equal(ok.value,42)
  ok.default.value=7
  assert.equal(ok.value,7)
  assert.equal(await a(),ok)
  assert.equal(calls,2)
})

test('attribute groups keep the same path distinct and expose only the JSON default',async()=>{
  const setup=options('send(s=>[import("./part"+s,{with:{type:"json"}}),'+
    'import("./part"+s,{with:{type:"text"}}),import("./part"+s,{with:{type:"bytes"}})])',
    {'part.js':'{"x":1}'})
  const {code,api}=execute(setup)
  assert.equal(code.split(' = __glob({').length,4)
  const [json,text,bytes]=await Promise.all(api('.js'))
  assert.deepEqual(Object.keys(json),['default'])
  assert.deepEqual(json.default,{x:1})
  assert.equal(Object.getPrototypeOf(json),null)
  assert.equal(Object.isExtensible(json),false)
  assert.equal(text.default,'{"x":1}')
  assert.deepEqual([...bytes.default],[123,34,120,34,58,49,125])
  const next=await Promise.all(api('.js'))
  assert.equal(next[0],json)
  assert.equal(next[1],text)
  assert.equal(next[2],bytes)
  assert.throws(()=>buildSync(options('send(s=>import("./part"+s,{with:{type:"json"}}))',
    {'part.js':'{oops'})),/JSON|Unexpected/)
})

test('generated bindings do not capture authored names or shadowed globals',async()=>{
  const {api}=execute(options('const __glob=5,require_x=6,globImport_lib=7,__toESM=8;'+
    'send(v=>[__glob,require_x,globImport_lib,__toESM,import("./lib/"+v)])',{'lib/x.js':'module.exports=9'}))
  const list=api('x.js')
  assert.deepEqual(list.slice(0,4),[5,6,7,8])
  assert.equal((await list[4]).default,9)
  const other=execute(options('send((Promise,Error)=>import("./x"))',{'x.js':'module.exports=11'}))
  assert.equal((await other.api(null,null)).default,11)
})

test('binary imports do not inherit local intrinsic bindings or expose byte offsets as exports',async()=>{
  const input=Uint8Array.of(255,0,128)
  const file={'b.bin':input}
  const {api:plain}=execute(options('import b from "./b.bin" with {type:"bytes"};'+
    'const Uint8Array=null;send([b,Uint8Array])',file))
  assert.deepEqual(plain,[Uint8Array.of(255,0,128),null])
  for(const supported of [undefined,{'from-base64':false}]){
    const {api:load}=execute({...options('send(n=>import("./b"+n,{with:{type:"bytes"}}))',file),supported})
    const ns=await load('.bin')
    assert.deepEqual(Object.keys(ns),['default'])
    assert.equal(Object.getPrototypeOf(ns),null)
    assert.equal(Object.isExtensible(ns),false)
    assert.deepEqual(ns.default,Uint8Array.of(255,0,128))
    assert.equal(ns.default.buffer.byteLength,3)
  }
})

test('static and dynamic imports reuse a single live CommonJS view',async()=>{
  const setup=options('import * as ns from "./item";send([ns,import("./item")])',{'item.js':'track();exports.x=2'})
  let count=0
  const {api:[ns,later]}=execute(setup,()=>count++)
  assert.equal(ns,await later)
  assert.equal(ns.x,2)
  assert.equal(count,1)
})
