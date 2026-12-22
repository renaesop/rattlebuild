import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

function options(source,extra={}){
  return {files:{'actions.js':source},entryPoints:['actions.js'],write:false,format:'esm',target:'es2016',bundle:true,...extra}
}
function print(source,extra){
  return printBundle(options(source,extra)).outputFiles[0].text
}

test('async arrows use their own class home object in the helper representation',()=>{
  const source='export default class extends Base{read(){return ()=>async ()=>super.send(4)} change=async()=>async()=>super.current=7;static start=async()=>super.open()}'
  const code=print(source)
  assert.match(code,/class _actions_default extends Base/)
  assert.match(code,/return \(\) => \(\) => __async\(null, null, function\* \(\) \{\s+return __superGet\(_actions_default\.prototype, this, "send"\)\.call\(this, 4\);/)
  assert.match(code,/__superSet\(_actions_default\.prototype, this, "current", 7\)/)
  assert.match(code,/__superGet\(_actions_default, _actions_default, "open"\)\.call\(this\)/)
})

test('executable super calls retain the lexical receiver and look up the current prototype',async()=>{
  const source=`class Child extends Base{
    read(){return ()=>async ()=>super.send(4)}
    change=async()=>async()=>super.current=7
    static start=async()=>super.open()
    static async task(){return ()=>super.send(2)}
  }return Child`
  const events=[]
  class Base{send(){throw Error('stale prototype')}}
  const Child=Function('Base',transformSync(source,{target:'es2016'}).code)(Base)
  const obj=new Child()
  const other={tag:3}
  const read=obj.read.call(other)()
  const update=await obj.change()
  const later=await Child.task.call(other)
  const open=Child.start
  const send=function(n){events.push([this,n]);return this.tag}
  Object.defineProperty(send,'call',{get(){throw Error('call was read')}})
  Object.setPrototypeOf(Child.prototype,{send,set current(n){events.push([this,n])}})
  Object.setPrototypeOf(Child,{send,open(){return this}})
  assert.equal(await read(),3)
  assert.equal(await update(),7)
  assert.equal(later(),3)
  assert.equal(await open.call(other),Child)
  assert.deepEqual(events,[[other,4],[obj,7],[other,2]])
  Object.setPrototypeOf(Child.prototype,{get current(){return 0}})
  await assert.rejects(update(),TypeError)
})

test('private methods and private arrow fields keep distinct home objects',()=>{
  const source='export default class extends Base{#call(){super.start()}static #step(){super.count++}#read=()=>{super.start()};static #update=()=>{super.count++}}'
  const code=print(source,{target:'es2021'})
  assert.match(code,/__superGet\(_actions_default\.prototype, this, "start"\)\.call\(this\);/)
  assert.match(code,/__superWrapper\(_actions_default, this, "count"\)\._\+\+;/)
  assert.match(code,/__privateAdd\(this, _read, \(\) => \{\s+super.start\(\);/)
  assert.match(code,/__superWrapper\(_actions_default, _actions_default, "count"\)\._\+\+;/)
  const run='class Child extends Base{#read=()=>super.get();static #bump(){return super.count++}read(){return this.#read()}static bump(){return this.#bump()}}return Child'
  class Base{get(){return this}static get count(){return this.n}static set count(value){this.n=value}}
  const Child=Function('Base',transformSync(run,{target:'es2021'}).code)(Base)
  const instance=new Child()
  assert.equal(instance.read(),instance)
  Child.n=3
  assert.equal(Child.bump(),3)
  assert.equal(Child.n,4)
  assert.throws(()=>Child.bump.call(class extends Child {}),TypeError)
})

test('same private spellings in separate modules allocate independent storage',()=>{
  const files={
    'entry.js':'export {default as A} from "./a";export {default as B} from "./b";',
    'a.js':'export default class extends Base{#run(){super.go()}}',
    'b.js':'export default class extends Base{#run(){super.tick++}}',
  }
  const code=printBundle({...options('',{target:'es2021'}),files,entryPoints:['entry.js']}).outputFiles[0].text
  assert.match(code,/var _default_instances, run_fn;/)
  assert.match(code,/var _default_instances2, run_fn2;/)
  assert.match(code,/__privateAdd\(this, _default_instances2\)/)
  assert.match(code,/_default_instances2 = new WeakSet\(\);\s+run_fn2 = function\(\)/)
})

test('static field arrows lower reads, assignments, optional calls and bound tags',()=>{
  const source='class Derived extends Parent {static run=key=>{return [super.x,super[key]++,super.x+=2,super.f?.(1),super[key]?.name,super.tag``]}}'
  const code=print(source,{bundle:false})
  assert.match(code,/__superGet\(_Derived, _Derived, "x"\)/)
  assert.match(code,/__superWrapper\(_Derived, _Derived, key\)\._\+\+/)
  assert.match(code,/__superSet\(_Derived, _Derived, "x", __superGet\(_Derived, _Derived, "x"\) \+ 2\)/)
  assert.match(code,/\(_a = __superGet\(_Derived, _Derived, "f"\)\) == null \? void 0 : _a\.call\(this, 1\)/)
  assert.match(code,/__superGet\(_Derived, _Derived, "tag"\)\.bind\(this\)``/)
  for(const target of ['es2016','es2021']){
    const log=[]
    class Parent {
      static get x(){log.push('read');return this.n}
      static set x(value){log.push(value);this.n=value}
      static tag(){return this}
    }
    const Derived=Function('Parent',transformSync(source+'return Derived',{target}).code)(Parent)
    Derived.n=2
    const read=Derived.run
    assert.deepEqual(read.call({},'x'),[2,2,5,undefined,undefined,Derived])
    assert.deepEqual(log,['read','read',3,'read',5,'read'])
    Object.setPrototypeOf(Derived,{get x(){return 9}})
    assert.throws(()=>read('x'),TypeError)
  }
})

test('a user reference named __async cannot be captured by prelinked task helpers',()=>{
  const code=print('async function test(){return __async(3)}',{bundle:false})
  assert.match(code,/return __async2\(this, null, function\* \(\) \{\s+return __async\(3\);/)
})
