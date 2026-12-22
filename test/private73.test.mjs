import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync, printBundle, buildSync} from '../index.mjs'

const brand={supported:{'class-private-brand-check':false}}
function options(source,extra={},entry='entry.js'){
  return {entryPoints:[entry],files:{[entry]:source},write:false,bundle:false,...extra}
}
function print(source,extra,entry){
  return printBundle(options(source,extra,entry)).outputFiles[0].text
}

test('unsupported private brand checks only extract inspected instance slots',()=>{
  const source='class Slot{#value=4;#other;test(obj){return [this.#value,this.#other,#value in obj]}}'
  const code=print(source,brand)
  assert.match(code,/var _value;\s*class Slot \{/)
  assert.match(code,/__privateAdd\(this, _value, 4\);\s*this\.#other = void 0;/)
  assert.match(code,/#other;\s*test\(obj\)/)
  assert.match(code,/return \[\s*__privateGet\(this, _value\),\s*this\.#other,\s*__privateIn\(_value, obj\)/)
  for(const minify of [false,true]){
    const Slot=Function(transformSync(source+'return Slot',{...brand,minify}).code)()
    const slot=new Slot()
    assert.deepEqual(slot.test(slot),[4,undefined,true])
    assert.deepEqual(slot.test(Object.create(slot)),[4,undefined,false])
    assert.deepEqual(slot.test(new Proxy(slot,{})),[4,undefined,false])
    assert.deepEqual(slot.test(()=>0),[4,undefined,false])
    for(const value of [1,undefined,null,false,'text',1n,Symbol()]){
      assert.throws(()=>slot.test(value),TypeError)
    }
    assert.throws(()=>slot.test.call({},slot),TypeError)
  }
})

test('the private in operator evaluates its operand once and uses the lexical private name',()=>{
  const source='class A{#id;check(){return #id in read()}}class B{#id;check(){return #id in read()}}return [new A(),new B()]'
  const log=[]
  const [a,b]=Function('read',transformSync(source,brand).code)(()=>{log.push(1);return a})
  assert.equal(a.check(),true)
  assert.equal(b.check(),false)
  assert.deepEqual(log,[1,1])
  assert.throws(()=>transformSync('class C{ok(){return #absent in this}}',brand),/#absent/)
})

test('private brand lowering respects unsupported field syntax and observable initialization order',()=>{
  const source='class Record{#item=3;#tail=4;read(){return [this.#item,this.#tail,#item in this]}}'
  const code=transformSync(source,{supported:{'class-private-brand-check':false,'class-private-field':false}}).code
  assert.doesNotMatch(code,/#tail/)
  assert.deepEqual(Function(code+'return new Record().read()')(),[3,4,true])
  const check='class Probe{#first=this.visible();#last=3;visible(){return #last in this}result(){return [this.#first,this.visible()]}}return new Probe().result()'
  assert.deepEqual(Function(transformSync(check,brand).code)(),[false,true])
})

test('private calls capture a computed receiver and short circuit the complete chain',()=>{
  const source=`class Target{
    #fn
    #self(){return this}
    constructor(fn){this.#fn=fn}
    invoke(){return load()?.#fn?.(arg())}
    method(){return load()?.#self?.(arg())}
    nested(){return load()?.child.#fn(arg()).done()}
    required(){return load().#fn(arg())}
  }`
  const text=print(source,{target:'es2019'})
  assert.match(text,/__privateGet\(_a, _fn\)\) == null \? void 0 : _b\.call\(_a, arg\(\)\)/)
  assert.match(text,/__privateMethod\(_a, _Target_instances, self_fn\)\) == null \? void 0 : _b\.call\(_a, arg\(\)\)/)
  for(const target of ['es2019','es2020']){
    const log=[]
    let receiver
    const Target=Function('load','arg',transformSync(source+'return Target',{target}).code)(
      ()=>{log.push('load');return receiver},
      ()=>{log.push('arg');receiver=null;return 42},
    )
    const fn=function(x){log.push([this,x]);return {done(){log.push('done');return x}}}
    Object.defineProperty(fn,'call',{get(){throw Error('call was read')}})
    const obj=new Target(fn)
    assert.equal(obj.invoke(),undefined)
    assert.equal(obj.method(),undefined)
    assert.equal(obj.nested(),undefined)
    assert.deepEqual(log.splice(0),['load','load','load'])
    receiver=new Target(null)
    assert.equal(obj.invoke(),undefined)
    assert.deepEqual(log.splice(0),['load'])
    assert.throws(()=>obj.required(),TypeError)
    assert.deepEqual(log.splice(0),['load','arg'])
    receiver={}
    assert.throws(()=>obj.invoke(),TypeError)
    assert.deepEqual(log.splice(0),['load'])
    receiver=obj
    assert.equal(obj.method(),obj)
    assert.deepEqual(log.splice(0),['load','arg'])
    receiver=obj
    obj.invoke()
    assert.deepEqual(log.splice(0),['load','arg',[obj,42]])
    receiver={get child(){log.push('get');return obj}}
    assert.equal(obj.nested(),42)
    assert.deepEqual(log.splice(0),['load','get','arg',[obj,42],'done'])
  }
})

test('a private accessor read through a call retains its getter and brand',()=>{
  const source='class Owner{get #v(){return this.value}read(load){load().#v}}'
  const target='es2019'
  assert.match(print(source,{target}),/__privateGet\(load\(\), _Owner_instances, v_get\);/)
  const Owner=Function(transformSync(source+'return Owner',{target}).code)()
  const obj=new Owner()
  const events=[]
  Object.defineProperty(obj,'value',{get(){events.push(this)}})
  obj.read(()=>obj)
  assert.deepEqual(events,[obj])
  assert.throws(()=>obj.read(()=>({})),TypeError)
})

test('private storage constructors remain unbound beside exported classes with the same name',async()=>{
  const source='export class WeakMap{#x=8;read(){return this.#x}}export class WeakSet{#self(){return this}read(){return this.#self()}}'
  const extra={target:'es2015',bundle:true,format:'esm'}
  const names=print(source,extra,'entry.ts')
  assert.match(names,/var _x;\s*var WeakMap2 = class \{/)
  assert.match(names,/_x = new WeakMap\(\);\s*var _WeakSet_instances, self_fn;\s*var WeakSet2 = class \{/)
  assert.match(names,/_WeakSet_instances = new WeakSet\(\);/)
  assert.match(names,/WeakMap2 as WeakMap,\s*WeakSet2 as WeakSet/)
  for(const prefix of ['', 'export const WeakMap2=10,WeakSet2=11;']){
    const code=buildSync(options(prefix+source,extra,'entry.ts')).outputFiles[0].text
    const exports=await import('data:text/javascript,'+encodeURIComponent(code))
    assert.equal(exports.WeakMap.name,'WeakMap')
    assert.equal(exports.WeakSet.name,'WeakSet')
    assert.equal(new exports.WeakMap().read(),8)
    const obj=new exports.WeakSet()
    assert.equal(obj.read(),obj)
    assert.throws(()=>obj.read.call({}),TypeError)
    if(prefix)assert.deepEqual([exports.WeakMap2,exports.WeakSet2],[10,11])
  }
})

test('tree shaking keeps the imported class when private helpers displace its binding',async()=>{
  for(const prefix of ['', 'const WeakMap2=7;']){
    const files={
      'classes.ts':prefix+'export class WeakMap{#a=4;read(){return this.#a}}export class WeakSet{#b(){}}',
      'entry.ts':'import {WeakMap as A} from "./classes";export const actual=[A.name,new A().read()]',
    }
    const build=buildSync({files,entryPoints:['entry.ts'],format:'esm',target:'es2015',bundle:true,write:false})
    const {actual}=await import('data:text/javascript,'+encodeURIComponent(build.outputFiles[0].text))
    assert.deepEqual(actual,['WeakMap',4])
  }
})

test('private storage next to a renamed export cannot collide with later class aliases',async()=>{
  const source='export class WeakMap{#a=9;read(){return this.#a}}class a{static #x=1;static get(){return a.#x}}export const result=a.get()'
  const {code}=transformSync(source,{target:'es2019'})
  const mod=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.equal(mod.result,1)
  assert.equal(new mod.WeakMap().read(),9)
})
