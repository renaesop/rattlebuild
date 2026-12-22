import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

function emit(files,compile=buildSync,options={}) {
  return compile({files,entryPoints:['main.js'],write:false,bundle:true,format:'esm',...options}).outputFiles[0].text
}
function execute(code) {
  return import('data:text/javascript,'+encodeURIComponent(code))
}

test('dynamic import observes a static cycle with an asynchronous dependency',async()=>{
  const files={
    'main.js':'await import("./app")',
    'app.js':'import {read} from "./a"; report(read())',
    'a.js':'import {check} from "./b"; import {value} from "./delayed"; export function read(){return check()+value}',
    'b.js':'import {read} from "./a"; export function check(){return typeof read}',
    'delayed.js':'export const value=await Promise.resolve(42)'
  }
  const text=emit(files,printBundle)
  assert.doesNotMatch(text,/var __promise/)
  assert.match(text,/async "b.js"\(\) \{\n    await init_a\(\);/)
  assert.match(text,/async "a.js"\(\) \{\n    await init_b\(\);\n    await init_delayed\(\);/)
  assert.match(text,/await init_app\(\)\.then\(\(\) => app_exports\);/)
  const api=await execute('export const events=[];function report(x){events.push(x)}\n'+emit(files))
  assert.deepEqual(api.events,['function42'])
  const failed={...files,'delayed.js':'export const value=await Promise.reject(new Error("delayed rejection"))'}
  await assert.rejects(execute(emit(failed)),/delayed rejection/)
})

test('a script uses the original CommonJS receiver in arrows, class heritage and computed member names',async()=>{
  const files={'main.js':[
    'this.key="nameKey";this.Parent=class {}',
    'this.read=(x=this)=>[x,this]',
    'this.Child=class extends this.Parent {',
    ' [this.key]=this; static [this.key]=this; method(x=this){return x}',
    ' static {this.here=this}',
    '}'
  ].join('\n')}
  for(const minify of [false,true]) {
    const api=(await execute(emit(files,buildSync,{minify}))).default
    assert.equal(api.read()[0],api)
    assert.equal(api.read({})[1],api)
    const child=new api.Child()
    assert.ok(child instanceof api.Parent)
    assert.equal(child.nameKey,child)
    assert.equal(child.method(),child)
    assert.equal(api.Child.nameKey,api.Child)
    assert.equal(api.Child.here,api.Child)
  }
  const printed=emit(files,printBundle)
  assert.match(printed,/class extends exports.Parent/)
  assert.match(printed,/\[exports.key\] = this;/)
  assert.match(printed,/method\(x = this\)/)
})

test('a local or reassigned exports does not change the CommonJS receiver',async()=>{
  for(const source of [
    'this.check=()=>{let exports={};return this!==exports}',
    'exports={};this.check=()=>this!==exports'
  ]) {
    const api=(await execute(emit({'main.js':source}))).default
    assert.equal(api.check(),true)
  }
  for(const source of [
    'class T {static { this.key=1 } field=this; get(){return this}}; new T()',
    'const x={this:0,method(y=this){return y}}; x.method()',
    'function take(x=this){return this};take()'
  ]) {
    const api=await execute(emit({'main.js':source}))
    assert.equal('default' in api,false)
  }
})

test('static fields construct the inner class while preserving the outer temporal dead zone',async()=>{
  const files={'main.js':'class Packet{static current=new Packet} let current=Packet.current;export const info=[current.constructor.name,current instanceof Packet]'}
  assert.match(emit(files,printBundle),/var Packet = class _Packet \{\n  static current = new _Packet\(\);\n\};\nvar current = Packet.current;/)
  assert.deepEqual((await execute(emit(files))).info,['Packet',true])
  const early=emit({'main.js':'read();class Packet{static x=new Packet}function read(){return Packet}'})
  await assert.rejects(execute(early),ReferenceError)
  const collision=emit({'main.js':'let _Packet=5;class Packet{static x=new Packet}export const saved=[_Packet,Packet.x instanceof Packet]'})
  assert.deepEqual((await execute(collision)).saved,[5,true])
})

test('a sloppy for-in initializer stays under its guard when the script joins an ES module',async()=>{
  const files={'main.js':'import "./side"',
    'side.js':'if (run) for(var key=init() in source()) note(key); else note("skip");note(key)'}
  for(const minify of [false,true]) {
    const output=emit(files,buildSync,{minify})
    for(const run of [true,false]) {
      const mod=await execute('export const events=[];const run='+run+
        ';function init(){events.push("init");return 0}function source(){events.push("source");return {a:1}}function note(v){events.push(v)}\n'+output)
      assert.deepEqual(mod.events,run?['init','source','a','a']:['skip',undefined])
    }
  }
  const printed=emit({'main.js':'import "./side"','side.js':'if (run) for(var key=init() in source()) ;'},printBundle)
  assert.match(printed,/if \(run\) \{\n  key = init\(\);\n  for \(key in source\(\)\) ;\n\}\nvar key;/)
  assert.throws(()=>emit({'main.js':'"use strict";if (run) for(var key=init() in source()) ;'}),/initializers inside for-in/)
})
