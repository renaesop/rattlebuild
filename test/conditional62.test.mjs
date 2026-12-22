import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,build,printBundle} from '../index.mjs'

function options(src,files={},extra={}){
  return {files:{'app.js':src,...files},entryPoints:['app.js'],bundle:true,write:false,format:'esm',...extra}
}
function link(src,files,extra){
  return buildSync(options(src,files,extra)).outputFiles[0].text
}
const load=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('nested require choices resolve literal paths and evaluate only the selected branch',()=>{
  const src='send((x,y,f)=>require(x() ? y() ? "pkg" : "./b" : f()).n)'
  for(const format of ['esm','cjs','iife'])for(const minify of [false,true]){
    const output=link(src,{'b.js':'record("b");exports.n=42'},{format,minify,external:['pkg']})
    const calls=[]
    let read
    Function('send','record','require',output)(fn=>read=fn,name=>calls.push(name),id=>{calls.push(id);return {n:7}})
    const yes=()=>{calls.push(true);return true},no=()=>{calls.push(false);return false}
    const other=()=>{calls.push('f');return 'other'}
    assert.deepEqual(calls,[])
    assert.equal(read(yes,no,other),42)
    assert.equal(read(yes,no,other),42)
    assert.equal(read(no,yes,other),7)
    assert.equal(read(yes,yes,other),7)
    assert.deepEqual(calls,[true,false,'b',true,false,false,'f','other',true,true,'pkg'])
  }
})

test('conditional imports preserve chaining, argument effects and namespace identity',async()=>{
  const src='export const read=(f,g)=>import(f() ? "./one" : g() ? \x60./two\x60 : "./one").then(ns=>ns);'
  const files={'one.js':'export const n=1','two.js':'export const n=2'}
  for(const minify of [false,true]){
    const {read}=await load(link(src,files,{minify}))
    let count=0
    const one=await read(()=>true,()=>assert.fail())
    assert.equal(one.n,1)
    assert.equal((await read(()=>false,()=>++count)).n,2)
    assert.equal(await read(()=>false,()=>false),one)
    assert.equal(count,1)
    assert.throws(()=>read(()=>{throw Error("test")}),/test/)
  }
})

test('attributes reach each live plugin resolution, skipping statically dead paths',async()=>{
  const requests=[]
  const result=await build(options('export const read=x=>import(x ? (false ? "./missing" : "./a.js") : "./b.js",{with:{type:"json"}})',
    {'a.js':'{"n":3}','b.js':'{"n":7}'},{plugins:[{name:'record',setup(api){
      api.onResolve({filter:/^\.\//},args=>{requests.push([args.kind,args.path,args.with.type])})
    }}]}))
  assert.deepEqual(requests,[['dynamic-import','./a.js','json'],['dynamic-import','./b.js','json']])
  const {read}=await load(result.outputFiles[0].text)
  assert.equal((await read(true)).default.n,3)
  assert.equal((await read(false)).default.n,7)
  assert.throws(()=>link('send(x=>require(x ? "./missing" : "./b"))',{'b.js':'exports.v=1'}),/Could not resolve/)
})

test('require.resolve preserves a computed arm, lexical require and optional errors',()=>{
  const src='send([(x,id)=>require.resolve(x ? "pkg" : id), (require,x)=>require(x?"./no":"./no2"),'+
    'x=>{try{return require(x?"optional":"./value")}catch{return 11}}])'
  const calls=[]
  let api
  const host=()=>{throw Error('unavailable')}
  host.resolve=id=>{calls.push(id);return 'resolved '+id}
  const code=link(src,{'value.js':'module.exports=42'},{format:'cjs',platform:'node',external:['pkg']})
  Function('send','require',code)(v=>api=v,host)
  assert.equal(api[0](true,'alt'),'resolved pkg')
  assert.equal(api[0](false,'alt'),'resolved alt')
  assert.deepEqual(calls,['pkg','alt'])
  assert.equal(api[1](x=>x,true),'./no')
  assert.equal(api[2](true),11)
  assert.equal(api[2](false),42)
})

test('resolved host calls stay in conditional arms in the link plan',()=>{
  const src='require.resolve(x?"a":y?"b":"c");require.resolve(x?y?"a":"b":c)'
  const result=printBundle(options(src,{}, {platform:'node',format:'cjs',external:['a','b','c']}))
  assert.equal(result.outputFiles[0].text,'// app.js\nx ? require.resolve("a") : y ? require.resolve("b") : require.resolve("c");\n'+
    'x ? y ? require.resolve("a") : require.resolve("b") : require.resolve(c);\n')
})

test('a conditional arm can be a glob, a nested request or an evaluated sequence',async()=>{
  const src='send({load:(x,n)=>import(x?"./data/"+n+".js":"./stable.js",{with:{type:"json"}}),'+
    'now:(x,n)=>require(x ? "./mods/"+n+".js" : "./fallback"),'+
    'other:(x,f)=>require(x ? (f(),"host") : require("./path"))})'
  const files={'data/a.js':'{"a":4}','stable.js':'{"b":3}','mods/a.js':'module.exports=5',
    'fallback.js':'module.exports=6','path.js':'module.exports="dep"'}
  for(const minify of [false,true]){
    const calls=[]
    let api
    const code=link(src,files,{format:'cjs',minify})
    Function('send','require',code)(fn=>api=fn,id=>{calls.push(id);return 7})
    assert.equal(api.now(true,'a'),5)
    assert.equal(api.now(false,'a'),6)
    assert.equal((await api.load(true,'a')).default.a,4)
    assert.equal((await api.load(false,'z')).default.b,3)
    await assert.rejects(api.load(true,'z'),/Module not found/)
    assert.equal(api.other(true,()=>calls.push('f')),7)
    assert.equal(api.other(false,()=>assert.fail()),7)
    assert.deepEqual(calls,['f','host','dep'])
  }
})

test('computed import arms preserve the surrounding scope, including a live imported path',async()=>{
  const src='import {path} from "./path";export async function read(x){return (await import(x ? "./local" : path)).default}'
  const files={'local.js':'export default 17','path.js':'export const path="data:text/javascript,export default 42"'}
  const mod=await load(link(src,files))
  assert.equal(await mod.read(true),17)
  assert.equal(await mod.read(false),42)
})

test('a dynamic host path and a local literal can share a conditional under target lowering',async()=>{
  const src='send(x=>import(x ? "./local" : value))'
  const files={'local.js':'module.exports=17'}
  for(const target of ['chrome62','es5']){
    let read,calls=0
    const code=link(src,files,{target,format:'cjs'})
    const value={toString(){calls++;return 'external'}}
    Function('send','require','value',code)(fn=>read=fn,id=>id==='external'?42:0,value)
    assert.equal((await read(true)).default,17)
    assert.equal(calls,0)
    const p=read(false)
    assert.equal(calls,1)
    assert.equal((await p).default,42)
  }
})

test('a computed module.require arm uses the host outside a local require shadow',()=>{
  const src='module.exports=(v,require)=>[module.require(v?"./local":name),require("same")]'
  for(const minify of [false,true]){
    const mod={exports:{}}
    const log=[]
    const code=link(src,{'local.js':'module.exports=5'},{format:'cjs',minify})
    Function('module','require','name',code)(mod,k=>{log.push(k);return 'host:'+k},'late')
    assert.deepEqual(mod.exports(true,x=>x),[5,'same'])
    assert.deepEqual(log,[])
    assert.deepEqual(mod.exports(false,x=>x),['host:late','same'])
    assert.deepEqual(log,['late'])
  }
})

test('the option expression and a shadowed module remain under caller control',async()=>{
  const src='export function other(module,x){return module.require(x ? "./skip" : "./bad")};'+
    'export function read(pick,options){return import(pick()?"./skip":"./bad",options())}'
  const {read,other}=await load(link(src,{}))
  assert.equal(other({require:id=>id},false),'./bad')
  const events=[]
  assert.throws(()=>read(()=>{events.push(1);return true},()=>{events.push(2);throw Error("stop")}),/stop/)
  assert.deepEqual(events,[1,2])
})
