import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

function options(source,extra={}){
  return {files:{'task.js':source},entryPoints:['task.js'],format:'esm',target:'es2016',bundle:false,write:false,...extra}
}
function print(source,extra){
  return printBundle(options(source,extra)).outputFiles[0].text
}

test('only a recorded default export can claim a generated class binding',async()=>{
  for(const name of ['__rb_default','__rb_default_','__rb_defaultTask']){
    const value='class extends Base{work(){return async()=>super.run(1)}}'
    const source='let '+name+'='+value+';'+name+'=null;'
    const direct=print(source)
    assert.ok(direct.startsWith('let '+name+' = class extends Base {'))
    assert.ok(!direct.includes(name+'_home'))
    const module='class Base{run(n){return n}}export '+source+'export default class extends Base{work(){return async()=>super.run(2)}}'
    const linked=print(module,{bundle:true})
    assert.match(linked,/class _task_default extends Base/)
    assert.ok(!linked.includes(name+'_home'))
    const text=buildSync(options(module,{bundle:true})).outputFiles[0].text
    const exports=await import('data:text/javascript,'+encodeURIComponent(text))
    assert.equal(exports[name],null)
    assert.equal(await new exports.default().work()(),2)
  }
})

test('awaited super operations distinguish method receivers from static field receivers',async()=>{
  const fields='[await super[key],await (super[key]+=2),await super[key]++,await super.fire?.(3),await ([super[key]]=[5])]'
  const source='class Child extends Base{async work(key){return '+fields+'}static run=async key=>{return '+fields+'}}'
  const refs=print(source)
  assert.match(refs,/work\(key\) \{\s+return __async\(this, null, function\* \(\) \{/)
  assert.match(refs,/yield __superGet\(_Child\.prototype, this, key\)/)
  assert.match(refs,/yield __superSet\(_Child, _Child, key, __superGet\(_Child, _Child, key\) \+ 2\)/)
  assert.match(refs,/yield \[__superWrapper\(_Child, _Child, key\)\._\] = \[5\]/)
  for(const target of ['es2016','es2021']){
    const events=[]
    const proto={get value(){events.push(['read',this]);return this.n},set value(n){events.push([n,this]);this.n=n}}
    class Base{}
    Object.setPrototypeOf(Base.prototype,proto)
    Object.setPrototypeOf(Base,proto)
    const Child=Function('Base',transformSync(source+'return Child',{target}).code)(Base)
    const other={n:1}
    Child.n=1
    for(const [call,receiver] of [[Child.prototype.work,other],[Child.run,Child]]){
      assert.deepEqual(await call.call(other,'value'),[1,3,3,undefined,[5]])
      assert.deepEqual(events.splice(0),[['read',receiver],['read',receiver],[3,receiver],['read',receiver],[4,receiver],[5,receiver]])
    }
    Object.setPrototypeOf(Child,{get value(){return 0}})
    await assert.rejects(Child.run('value'),TypeError)
  }
})

test('a yielded prefix update is printed separately from a postfix increment of an identifier',()=>{
  const text=print('function* next(x){yield ++x;yield --x;}')
  assert.match(text,/yield \+\+x;/)
  assert.match(text,/yield --x;/)
  assert.match(transformSync('let yield=1;yield++').code,/yield\+\+;$/m)
})

test('a class returned from an async arrow keeps its own method and field receivers',async()=>{
  for(const prefix of ['','static ']){
    const source='let make=async()=>class extends Base{'+prefix+'x=super.read;'+prefix+'later=()=>super.read;'+prefix+'method(){return super.read}}'
    const text=print(source)
    assert.match(text,/make = \(\) => __async\(null, null, function\* \(\) \{/)
    if(prefix)assert.match(text,/__publicField\(_a, "later", \(\) => __superGet\(_a, _a, "read"\)\)/)
    else assert.match(text,/__publicField\(this, "later", \(\) => super.read\)/)
    for(const target of ['es2016','es2021']){
      class Base{get read(){return this}static get read(){return this}}
      const make=Function('Base',transformSync(source+';return make',{target}).code)(Base)
      const [A,B]=await Promise.all([make(),make()])
      assert.notEqual(A,B)
      const a=prefix?A:new A(), b=prefix?B:new B()
      assert.equal(a.x,a)
      assert.equal(b.later.call(a),b)
      assert.equal(a.method.call(b),b)
      Object.setPrototypeOf(prefix?A:A.prototype,{get read(){return 9}})
      assert.equal(a.later(),9)
      assert.equal(b.later(),b)
    }
  }
})

test('nested computed names read super at class evaluation and retain independent property keys',async()=>{
  const source='class Child extends Base{async make(){return class{[super.key]=2}}field=async()=>class{[super.key]=3};static async create(){return class{[super.key]=4}}static factory=async()=>class{[super.key]=5}}'
  const text=print(source)
  assert.match(text,/return _a = __superGet\(_Child\.prototype, this, "key"\), class/)
  assert.match(text,/return _a = __superGet\(_Child, _Child, "key"\), class/)
  for(const target of ['es2016','es2021']){
    const events=[]
    function key(obj){events.push(obj);return {[Symbol.toPrimitive](){events.push('coerce');return obj.prop}}}
    class Base{get key(){return key(this)}static get key(){return key(this)}}
    const Child=Function('Base',transformSync(source+'return Child',{target}).code)(Base)
    const obj=new Child()
    const other={prop:'first'}
    obj.prop='second'
    Child.prop='fourth'
    const A=await obj.make.call(other)
    const B=await obj.field.call(other)
    other.prop='third'
    const C=await Child.create.call(other)
    const D=await Child.factory.call(other)
    assert.deepEqual(events,[other,'coerce',obj,'coerce',other,'coerce',Child,'coerce'])
    assert.deepEqual([new A().first,new B().second,new C().third,new D().fourth],[2,3,4,5])
    assert.equal(events.length,8)
    const broken={get prop(){throw Error('key failed')}}
    await assert.rejects(Child.create.call(broken),/key failed/)
  }
})

test('object methods in a loop retain distinct home objects when called through another receiver',async()=>{
  const source=`for(let i=0;i<3;i++){
    keep({__proto__:{value(n){return i+n+this.offset}},async get(n){return super.value(n)}})
  }`
  for(const extra of [{target:'es2016'},{target:'esnext',supported:{'async-await':false}}]){
    const refs=print(source,extra)
    assert.match(refs,/for \(let i = 0; i < 3; i\+\+\) \{\s+let _a;\s+keep\(_a = \{/)
    assert.match(refs,/return __superGet\(_a, this, "value"\)\.call\(this, n\);/)
    const objects=[]
    Function('keep',transformSync(source,extra).code)(v=>objects.push(v))
    const other={offset:7}
    assert.deepEqual(await Promise.all(objects.map(obj=>obj.get.call(other,3))),[10,11,12])
    Object.setPrototypeOf(objects[0],{value(){return this}})
    assert.equal(await objects[0].get.call(other,3),other)
    assert.equal(await objects[1].get.call(other,3),11)
    Object.setPrototypeOf(objects[2],{get value(){throw Error('getter')}})
    await assert.rejects(objects[2].get(),/getter/)
  }
})

test('multiple object literals and local variable names never reuse another method home',()=>{
  const source='let _a=1;send({async x(){return super.take(_a)}},{async y(){return super.take(_a)}});'
  const refs=print(source)
  assert.match(refs,/__superGet\(_b, this, "take"\)/)
  assert.match(refs,/__superGet\(_c, this, "take"\)/)
  assert.doesNotThrow(()=>Function(print('if (flag) send({async x(){return super.call()}})')))
})

test('optional call slots do not shadow the captured home object',()=>{
  const code=print('keep({async read(){return super.foo?.(1)}})')
  assert.match(code,/let _a;\s+keep\(_a = /)
  assert.match(code,/var _b;\s+return \(_b = __superGet\(_a, this, "foo"\)\) == null \? void 0 : _b\.call\(this, 1\)/)
})

test('lifted static fields leave no invalid super syntax outside the class',async()=>{
  const source='class Item extends Base {static run=async key=>{return [await super[key]?.(7)]}}'
  const output=print(source,{target:'es2021'})
  assert.match(output,/__superGet\(_Item, _Item, key\)\?\.call\(this, 7\)/)
  assert.doesNotThrow(()=>Function(output))
  assert.throws(()=>Function('const run=()=>super.read?.(7)'),SyntaxError)
  for(const target of ['es2016','es2021']){
    class Base{static read(n){return [this,n]}}
    const Item=Function('Base',transformSync(source+'return Item',{target}).code)(Base)
    assert.deepEqual(await Item.run.call({},'read'),[[Item,7]])
    assert.deepEqual(await Item.run('absent'),[undefined])
  }
})

test('super method lookup precedes argument suspension and nullish calls skip it',async()=>{
  const source='class Item extends Base{async run(fn){return await super.fire?.(await fn())}}'
  assert.doesNotThrow(()=>Function(print(source)))
  for(const target of ['es2016','es2021']){
    const events=[]
    class Base{get fire(){events.push('getter');return function(n){events.push('call');return [this,n]}}}
    const Item=Function('Base',transformSync(source+'return Item',{target}).code)(Base)
    const item=new Item()
    let release
    const promise=item.run(()=>{events.push('arg');return new Promise(done=>{release=done})})
    assert.deepEqual(events,['getter','arg'])
    Object.setPrototypeOf(Item.prototype,{})
    release(9)
    assert.deepEqual(await promise,[item,9])
    assert.equal(await item.run(()=>events.push('skipped')),undefined)
    assert.deepEqual(events,['getter','arg','call'])
  }
})

test('grouping a super property preserves its receiver for calls and tags',async()=>{
  for(const expr of ['(super.read)()', '((super.read))?.()', '(super.read)``']){
    const source='class Item extends Base {async run(){return '+expr+'}}'
    assert.match(print(source),/__rabind\(__raget\("read"\)\)/)
    class Base{read(){return this}}
    const Item=Function('Base',transformSync(source+'return Item',{target:'es2016'}).code)(Base)
    const other={}
    assert.equal(await Item.prototype.run.call(other),other)
  }
})

test('a property named super is distinct from a SuperProperty',async()=>{
  const source='class Item extends Base{async run(obj){return [obj.super.foo,obj?.super.foo,super.super.foo]}}'
  const output=print(source)
  assert.match(output,/obj\.super\.foo/)
  assert.doesNotMatch(output,/obj\.__superGet/)
  class Base{get super(){return {foo:2}}}
  const Item=Function('Base',transformSync(source+'return Item',{target:'es2016'}).code)(Base)
  assert.deepEqual(await new Item().run({super:{foo:1}}),[1,1,2])
})
