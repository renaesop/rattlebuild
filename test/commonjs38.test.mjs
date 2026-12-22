import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as compiler from '../index.mjs'

const opts={entryPoints:['entry.js'],bundle:true,format:'esm',write:false}
const build=(files,settings={})=>compiler.buildSync({...opts,files,...settings}).outputFiles[0].text
const simple={'entry.js':'const get=require("./number");send(get())','number.js':'module.exports=function(){return 42}'}
const printed='// number.js\nvar require_number = __commonJS({\n  "number.js"(exports, module) {\n    module.exports = function() {\n      return 42;\n    };\n  }\n});\n\n// entry.js\nvar get = require_number();\nsend(get());\n'

test('ordinary bundles include the runtime and use the same module bodies as the linker printer',async()=>{
  const code=build(simple)
  assert.ok(code.endsWith(printed))
  assert.equal(code.indexOf('var __commonJS'),0)
  const seen=[]
  Function('send',code)(v=>seen.push(v))
  assert.deepEqual(seen,[42])
  const asyncBuild=await compiler.build({...opts,files:simple})
  assert.equal(asyncBuild.outputFiles[0].text,code)
  assert.equal(compiler.printBundle({...opts,files:simple}).outputFiles[0].text,printed)
  assert.throws(()=>compiler.printBundle({...opts,write:true,files:simple}),/virtual/)
  assert.throws(()=>compiler.printBundle({...opts,files:simple,readFile(){}}),/virtual/)
  assert.throws(()=>compiler.printBundle({...opts,files:simple,plugins:[]}),/virtual/)
  assert.throws(()=>compiler.buildSync({...opts,files:simple,omitRuntimeForTests:true}),/Invalid option/)
})

test('deferred CommonJS calls share one successful result, including falsey values',()=>{
  for(const value of [false,null,0,'',undefined]) {
    const calls=[]
    const code=build({'entry.js':'send(()=>require("./v"));send(()=>require("./v"))',
      'v.js':'track();module.exports=value'})
    const get=[]
    Function('send','track','value',code)(f=>get.push(f),()=>calls.push(1),value)
    assert.deepEqual(calls,[])
    assert.equal(get[0](),value)
    assert.equal(get[1](),value)
    assert.deepEqual(calls,[1])
  }
})

test('CommonJS cycles observe partial exports and preserve the original exports receiver',async()=>{
  const files={'entry.js':'exports.phase="start";const b=require("./b");exports.phase="end";module.exports={b,old:this}',
    'b.js':'const a=require("./entry");module.exports={phase:a.phase,a}'}
  const code=build(files)
  assert.match(code,/export default require_entry\(\);/)
  const {default:value}=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.equal(value.b.phase,'start')
  assert.equal(value.old.phase,'end')
  assert.equal(value.old,value.b.a)
})

test('throws discard the provisional cache entry so a repeated call tries again',()=>{
  let count=0,read
  const code=build({'entry.js':'publish(()=>require("./loader"))','loader.js':'exports.n=next()'})
  const fail=new Error('first')
  Function('publish','next',code)(f=>read=f,()=>{if(!count++)throw fail;return 42})
  assert.throws(read,e=>e===fail)
  const result=read()
  assert.equal(result.n,42)
  assert.equal(read(),result)
  assert.equal(count,2)
})

test('static imports of CommonJS use unbound calls, receivers and live reads',()=>{
  const code=build({'entry.js':'import f,{v,bump} from "./dep";import * as ns from "./dep";send([f(),v,bump(),ns.v,ns.f()===ns])',
    'dep.js':'function f(){"use strict";return this}f.f=f;f.v=40;f.bump=()=>++f.v;module.exports=f'})
  assert.match(code,/\b__toESM\(/)
  let results
  Function('send',code)(v=>results=v)
  assert.deepEqual(results,[undefined,40,41,41,true])
})

test('nested require and shadowed module bindings stay in their original scopes',()=>{
  const code=build({'entry.js':'const require_lib=40;function load(require){return require("./lib")}send([load(v=>v),require("./lib"),require_lib,__commonJS,__toESM])',
    'lib.js':'function f(module,exports){return module+exports} module.exports=f(1,1)'})
  const out=[]
  Function('send','__commonJS','__toESM',code)(x=>out.push(x),4,5)
  assert.deepEqual(out,[['./lib',2,40,4,5]])
})

test('CommonJS initialization respects early lexical reads, immutable variables and directives',()=>{
  const entry='send(require("./a"))'
  const src='"use strict"; let result=[];try{result.push(x)}catch(e){result.push(e.name)} const x=1;try{x=2}catch(e){result.push(e.name)} module.exports=[result,x,(function(){return this})()]'
  assert.throws(()=>build({'entry.js':entry,'a.js':src}),/a\.js:1:91: ERROR: Cannot assign to "x" because it is a constant/)
  const mod={}
  Function('module',compiler.transformSync(src).code)(mod)
  assert.deepEqual(mod.exports,[['ReferenceError','TypeError'],1,undefined])
  const code=build({'entry.js':entry,'a.js':src.replace('x=2','Object.freeze({}).x=2')})
  let result
  Function('send',code)(v=>result=v)
  assert.deepEqual(result,[['ReferenceError','TypeError'],1,undefined])
})

test('require of data modules retains object identity and data-only property names',()=>{
  const code=build({'entry.js':'const a=require("./cfg.json");send(a,require("./cfg.json"),require("./msg.txt"))',
    'cfg.json':'{"__proto__":{"value":42},"v":[false,null]}','msg.txt':'hello "world"'})
  let results
  Function('send',code)((...x)=>results=x)
  assert.equal(results[0],results[1])
  assert.equal(Object.getPrototypeOf(results[0]),Object.prototype)
  assert.equal(Object.hasOwn(results[0],'__proto__'),true)
  assert.equal(results[0].__proto__.value,42)
  assert.deepEqual(results[0].v,[false,null])
  assert.equal(results[2],'hello "world"')
})

test('generated module keys cannot break string, method or comment boundaries',()=>{
  const code=build({'entry.js':'send(require("./a\\n\\"b"))','a\n"b.js':'module.exports=42'})
  let result
  Function('send',code)(x=>result=x)
  assert.equal(result,42)
})

test('early reads through a hoisted function keep the temporal dead zone',()=>{
  const files={'entry.js':'send(require("./v"))',
    'v.js':'let error;try{read()}catch(e){error=e.name} const n=1;function read(){return n}module.exports=[error,n]'}
  let got
  Function('send',build(files))(x=>got=x)
  assert.deepEqual(got,['ReferenceError',1])
})

test('static requests share namespace identity even across spellings and local shadows',()=>{
  const files={'entry.js':'import d,* as a from "./v";import * as b from "./v.js";const f=a=>d.n+a;send(a===b,f(2),b.n)',
    'v.js':'exports.n=40'}
  let got
  Function('send',build(files))((...args)=>got=args)
  assert.deepEqual(got,[true,42,40])
})

test('wrapper declaration order and static execution order are independent',()=>{
  const files={'entry.js':'record(require("./a"));import item from "./b";record(item)',
    'a.js':'record("a");module.exports=1','b.js':'record("b");module.exports=2'}
  const code=build(files)
  const seen=[]
  Function('record',code)(v=>seen.push(v))
  assert.deepEqual(seen,['b','a',1,2])
  assert.ok(code.indexOf('// a.js')<code.indexOf('// b.js'))
})

test('writes through a resolved call or a default import reach the original object',()=>{
  const code=build({'entry.js':'import value from "./obj"; value.a=2;require("./obj").b=40;send(value.a+value.b)',
    'obj.js':'module.exports={}'})
  let answer
  Function('send',code)(x=>answer=x)
  assert.equal(answer,42)
})

test('an entry binding cannot capture a free variable of another module',()=>{
  for(const entry of ['const n=41;send(require("./v")+n)',
    'import * as n from "./num";send(require("./v")+n.value)']){
    const code=build({'entry.js':entry,'v.js':'module.exports=n','num.js':'exports.value=41'})
    let got
    Function('send','n','return (function(){\n'+code+'\n})()')(v=>got=v,1)
    assert.equal(got,42)
  }
})

test('entry strictness survives prepended helper declarations',()=>{
  for(const format of ['cjs','iife']){
    const code=build({'entry.js':'"use strict";require("./lib");Object.freeze({}).x=1','lib.js':'track()'},{format})
    let calls=0
    assert.throws(()=>Function('track',code)(()=>calls++),TypeError)
    assert.equal(calls,1)
  }
})

test('var declarations redeclare the existing CommonJS parameters',()=>{
  const code=build({'entry.js':'send(require("./a").x+require("./b"))',
    'a.js':'var exports;exports.x=40','b.js':'if(true){var x=2,module}module.exports=x'})
  let got
  Function('send',code)(v=>got=v)
  assert.equal(got,42)
})

test('a standalone CommonJS entry uses the host module and can return from its caller',async()=>{
  const text=build({'entry.js':'module.exports=123'},{format:'cjs',outfile:'out.js'})
  assert.equal(text,'// entry.js\nmodule.exports = 123;\n')
  const module={exports:{}}
  Function('module',text)(module)
  assert.equal(module.exports,123)
  const {outputFiles}=await compiler.build({entryPoints:['main'],bundle:true,format:'cjs',write:false,
    plugins:[{name:'virtual',setup(b){
      b.onResolve({filter:/^main$/},()=>({path:'a\nb',namespace:'c\rd'}))
      b.onLoad({filter:/.*/},()=>({contents:'return "ok"'}))
    }}]})
  assert.equal(Function(outputFiles[0].text)(),'ok')
})
