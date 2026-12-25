import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync, printBundle} from '../index.mjs'

const esm={bundle:true,entryPoints:['main.js'],format:'esm',write:false}
const printed=options=>printBundle(options).outputFiles[0].text
const executable=options=>buildSync(options).outputFiles[0].text
const url=code=>'data:text/javascript;charset=utf-8,'+encodeURIComponent(code)
const run=code=>import(url(code))

test('a script with a side-effect import keeps its receiver and runs the dependency first',async()=>{
  const options={...esm,files:{
    'main.js':'import "./script"; import "./lib"; import "./meta"',
    'script.js':'import "./lib"; record("script", this)',
    'lib.js':'export const unused = 7; record("lib", this)',
    'meta.js':'import.meta; record("meta", this)',
  }}
  const text=printed(options)
  assert.match(text,/init_lib\(\);\s+record\("script", exports\)/)
  assert.doesNotMatch(text,/unused|import\.meta/)
  assert.match(text,/record\("meta", void 0\)/)
  const {records}=await run('export const records=[];function record(...args){records.push(args)}\n'+executable(options))
  assert.deepEqual(records,[['lib',undefined],['script',{}],['meta',undefined]])
})

test('a CommonJS entry with external imports keeps the host receiver even without module',()=>{
  const options={...esm,format:'cjs',external:['pkg'],files:{
    'main.js':'import {value} from "pkg"; this.answer=value; record(this)',
  }}
  const code=executable(options)
  for(const exports of [{},Object.create(null)]) {
    const module=Object.getPrototypeOf(exports)===null?undefined:{exports}
    let receiver
    Function('module','exports','require','record',code)(module,exports,()=>({value:41}),x=>{receiver=x})
    assert.equal(receiver,exports)
    assert.equal(exports.answer,41)
    if(module) assert.equal(module.exports,exports)
  }
})

test('injected re-exports preserve dotted external names and provider order',()=>{
  const options={...esm,format:'cjs',inject:['./local.js','./re.js'],external:['pkg','other'],files:{
    'main.js':'let side=record("local"); record(key,q,t.x)',
    'local.js':'export const key=5; export const side=record("first")',
    're.js':'export {q} from "pkg"; export {"t.x"} from "other"',
  }}
  const text=printed(options)
  assert.match(text,/var side2 = record\("local"\)/)
  assert.match(text,/record\(key, import_pkg.q, t_x\)/)
  const log=[]
  Function('require','record',executable(options))(name=>{
    log.push(name)
    return name==='pkg'?{q:41}:{'t.x':42}
  },(...args)=>log.push(args))
  assert.deepEqual(log,[['first'],'pkg','other',['local'],[5,41,42]])
})

test('mangled properties stay distinct from ESM export names in both entry formats',async()=>{
  const options={...esm,entryPoints:['main.js','consumer.js'],outdir:'out',
    mangleProps:/_$/,mangleCache:{x_:'s',y_:'t',data_:'result'},files:{
      'main.js':'import {x_} from "./esm"; import {y_} from "./cjs"; import * as es from "./esm"; import * as c from "./cjs"; export let data_=[x_,y_,es.x_,c.y_]',
      'consumer.js':'let {x_}=require("./esm"); let {y_}=require("./cjs"); exports.data_=[x_,y_]',
      'cjs.js':'exports.y_=19',
      'esm.js':'export let x_=17',
    }}
  const [esmText,cjsText]=printBundle(options).outputFiles.map(f=>f.text)
  assert.match(esmText,/\[x_, import_cjs\.y_, esm_exports\.s, c\.t\]/)
  assert.match(cjsText,/var \{ s: x_2 \} = \(init_esm\(\), __toCommonJS\(esm_exports\)\)/)
  const [main,consumer]=buildSync(options).outputFiles
  assert.deepEqual((await run(main.text)).data_,[17,undefined,undefined,19])
  assert.deepEqual((await run(consumer.text)).default,{result:[undefined,19]})
})

test('cyclic and repeated require calls share one initialized export object',async()=>{
  const options={...esm,mangleProps:/_$/,mangleCache:{value_:'v'},files:{
    'main.js':'const a=require("./a"); export const result=[a===require("./a"),a.value_,a.b.seen]',
    'a.js':'exports.value_=3; exports.b=require("./b"); exports.value_++',
    'b.js':'exports.seen=require("./a").value_',
  }}
  assert.deepEqual((await run(executable(options))).result,[true,4,3])
})

test('split output records runtime and dynamic edges and attributes bytes to the emitting file',async()=>{
  const options={...esm,splitting:true,outdir:'out',metafile:true,external:['pkg'],files:{
    'main.js':'import v from "./v"; export const ref=[v,require("pkg"),require("./cjs"),import("./lazy")]',
    'v.js':'export default 8',
    'cjs.js':'module.exports=7',
    'lazy.js':'export default 9',
  }}
  const {outputFiles,metafile:{outputs}}=buildSync(options)
  assert.deepEqual(buildSync(options).metafile.outputs,outputs)
  const [main,lazy,runtime]=outputFiles
  const path=f=>'out/'+f.path.split('/').at(-1)
  assert.deepEqual(outputs[path(main)].imports,[
    {path:path(runtime),kind:'import-statement'},
    {path:'pkg',kind:'require-call',external:true},
    {path:path(lazy),kind:'dynamic-import'},
  ])
  assert.deepEqual(outputs[path(runtime)].exports,['__commonJS','__require'])
  for(const f of outputFiles) assert.equal(outputs[path(f)].bytes,f.contents.length)
  const relative=f=>'./'+f.path.split('/').at(-1)
  const shared=url('const require=id=>id;\n'+runtime.text)
  const dynamic=url(lazy.text.replace(relative(runtime),shared))
  const {ref}=await run(main.text.replace(relative(runtime),shared).replace(relative(lazy),dynamic))
  assert.deepEqual(ref.slice(0,3),[8,'pkg',7])
  assert.equal((await ref[3]).default,9)
})

test('ES2017 object rest preserves RHS identity, excluded keys and symbols',()=>{
  const options={entryPoints:['main.ts'],write:false,bundle:false,target:'es2017',files:{
    'main.ts':'function f({first,...rest}: any) {return rest} let rest; let result = ({...rest} = get()); record(f(result),rest,result)',
  }}
  const text=printed(options)
  assert.match(text,/__objRest\(\w+, \["first"\]\)/)
  assert.match(text,/__objRest\((\w+) = get\(\), \[\]\), \1/)
  const symbol=Symbol(),source={first:1,last:2,[symbol]:3}
  let calls=0,values
  Function('get','record',executable(options))(()=>{calls++;return source},(...args)=>{values=args})
  assert.equal(calls,1)
  assert.deepEqual(values[0],{last:2,[symbol]:3})
  assert.deepEqual(values[1],source)
  assert.notEqual(values[1],source)
  assert.equal(values[2],source)
})

test('a lowered rest-only assignment copies nullish sources into fresh objects',()=>{
  const options={entryPoints:['main.ts'],write:false,bundle:false,target:'es2017',files:{
    'main.ts':'let a, b; const value=({...a}=null); ({...b}=undefined); record(value,a,b)',
  }}
  let values
  Function('record',executable(options))((...args)=>{values=args})
  assert.deepEqual(values,[null,{},{}])
  assert.notEqual(values[1],values[2])
})

test('decorated computed members evaluate keys once before parameter and member decorators',async()=>{
  const options={...esm,entryPoints:['main.ts'],tsconfigRaw:{compilerOptions:{
    experimentalDecorators:true,useDefineForClassFields:false,
  }},files:{
    'main.ts':'export default class { @tag [key("x")] = 3; @tag [key("y")](@param arg: number) {return this.x+arg} }',
  }}
  const text=printed(options)
  assert.match(text,/var main_default = class/)
  assert.match(text,/this\[_b\] = 3;/)
  assert.match(text,/_b = key\("x"\), _a = key\("y"\)/)
  assert.match(text,/__decorateParam\(0, param\)/)
  const helpers=`
    export const events=[]
    function key(k) { events.push(k); return k }
    function tag(_,k) { events.push('tag '+k) }
    function param(_,k,i) { events.push('param '+k+i) }
  `
  const {default:Type,events}=await run(helpers+executable(options))
  assert.equal(new Type().y(4),7)
  assert.equal(new Type().x,3)
  assert.deepEqual(events,['x','y','tag x','param y0','tag y'])
})

test('mixed namespace getters expose an own __proto__ binding',async()=>{
  const options={...esm,mangleProps:/_key$/,files:{
    'main.js':'import * as values from "./values"; import other from "./other"; export const pair=[values,other.ok_key]',
    'values.js':'const data=23; export {data as __proto__}',
    'other.js':'module.exports={ok_key:1}',
  }}
  const {pair:[values,number]}=await run(executable(options))
  assert.equal(number,1)
  assert.ok(Object.hasOwn(values,'__proto__'))
  assert.equal(values.__proto__,23)
  assert.equal(Object.getPrototypeOf(values),null)
})

test('a replacement class is visible to methods while static fields see the original',async()=>{
  const options={...esm,entryPoints:['model.ts'],tsconfigRaw:{compilerOptions:{
    experimentalDecorators:true,useDefineForClassFields:false,
  }},files:{
    'model.ts':'@swap export default class Model { static old = new Model(); clone() {return new Model()} }',
  }}
  const text=printed(options)
  assert.match(text,/Model\.old = new Model\(\);\s+Model = __decorateClass/)
  const {default:Model}=await run('function swap(Base) {return class extends Base {}}\n'+executable(options))
  assert.equal(Model.old instanceof Model,false)
  assert.equal(Model.old.clone() instanceof Model,true)
})

test('rest lowering keeps catch bindings and per-iteration values separate',()=>{
  const options={entryPoints:['loop.ts'],write:false,bundle:false,target:'es2017',files:{
    'loop.ts':'let list=[]; for (let {...item} of [{id:1},{id:2}]) list.push(()=>item.id); try {throw {id:3}} catch ({...item}) {list.push(()=>item.id)} record(list.map(f=>f()))',
  }}
  const text=printed(options)
  assert.doesNotMatch(text,/\.\.\.item/)
  let values
  Function('record',executable(options))(items=>{values=items})
  assert.deepEqual(values,[1,2,3])
})
