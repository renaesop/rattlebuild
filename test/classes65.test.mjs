import assert from 'node:assert/strict'
import {test} from 'node:test'
import {printParsed,transformSync} from '../index.mjs'

const emit=async(source,target='es2019')=>(await printParsed(source,{target})).code
const run=(source,target='es2019',minify=false)=>Function(transformSync(source,{target,minify}).code)()

test('private prefix and postfix updates preserve ToNumeric and the returned value',async()=>{
  const source='class Cell{#n=4;up(){this.#n++;++this.#n}down(){return this.#n--}read(){return this.#n}}'
  const text=await emit(source)
  assert.match(text,/__privateWrapper\(this, _n\)\._\+\+;\n    \+\+__privateWrapper\(this, _n\)\._;/)
  for(const minify of [false,true]){
    const Cell=run(source+'return Cell','es2020',minify)
    const instance=new Cell()
    instance.up()
    assert.equal(instance.down(),6)
    assert.equal(instance.read(),5)
    assert.throws(()=>instance.up.call({}),TypeError)
    assert.deepEqual(run('class C{#n=9n;up(){return this.#n++}now(){return --this.#n}}let c=new C;return [c.up(),c.now()]','es2020',minify),[9n,9n])
  }
})

test('private assignment lowering preserves operator precedence, value order and abrupt completion',async()=>{
  const source='class C{#n=4;run(f){this.#n+=1;this.#n**=2;this.#n*=f()+1;this.#n>>=1;return this.#n}}'
  assert.match(await emit(source,'es2015'),/__privateSet\(this, _n, __pow\(__privateGet\(this, _n\), 2\)\);/)
  assert.match(await emit(source),/__privateSet\(this, _n, __privateGet\(this, _n\) \*\* 2\);/)
  for(const target of ['es2015','es2019','es2020']){
    const C=run(source+'return C',target)
    assert.equal(new C().run(()=>3),50)
    const Box=run('class Box{#x;set(f){this.#x=f()}add(f){this.#x+=f()}value(){return this.#x}}return Box',target)
    const events=[]
    const value=new Box()
    const mark=()=>events.push(1)
    assert.throws(()=>value.set.call({},mark),TypeError)
    assert.throws(()=>value.add.call({},mark),TypeError)
    assert.deepEqual(events,[1])
    value.set(()=>5)
    assert.throws(()=>value.add(()=>{throw Error("stop")}),/stop/)
    assert.equal(value.value(),5)
  }
})

test('optional private reads guard the correct receiver before checking its brand',async()=>{
  const source='class Item{#x;get(){return this?.#x.value}next(){return this?.other.#x}maybe(){return this.#x?.value}}'
  const text=await emit(source)
  assert.match(text,/this == null \? void 0 : __privateGet\(this, _x\).value/)
  assert.match(text,/this == null \? void 0 : __privateGet\(this.other, _x\)/)
  assert.match(text,/\(_a = __privateGet\(this, _x\)\) == null \? void 0 : _a.value/)
  assert.match(await emit(source,'es2020'),/__privateGet\(this, _x\)\?\.value/)
  for(const target of ['es2015','es2019','es2020']){
    const Item=run(source+'return Item',target)
    const item=new Item()
    assert.equal(item.get.call(null),undefined)
    assert.equal(item.next.call(undefined),undefined)
    assert.throws(()=>item.get(),TypeError)
    assert.throws(()=>item.next(),TypeError)
    assert.throws(()=>item.maybe.call({}),TypeError)
    assert.equal(item.maybe(),undefined)
  }
})

test('private accessor assignment stores the receiver once and applies the setter to the original object',async()=>{
  const source='class Box{get #x(){return this.n}set #x(v){this.n=v}run(f){f().#x++;f().#x+=2;f().#x??=8}}'
  const text=await emit(source)
  assert.match(text,/__privateWrapper\(f\(\), _Box_instances, x_set, x_get\)\._\+\+/)
  assert.match(text,/__privateSet\(_a = f\(\), _Box_instances, __privateGet\(_a, _Box_instances, x_get\) \+ 2, x_set\)/)
  for(const target of ['es2015','es2019','es2020']){
    const Box=run(source+'return Box',target)
    const log=[]
    const item=new Box()
    let n=1
    Object.defineProperty(item,'n',{get(){log.push('get');return n},set(v){log.push(v);n=v}})
    item.run(()=>{log.push('recv');return item})
    assert.deepEqual(log,['recv','get',2,'recv','get',4,'recv','get'])
    assert.equal(n,4)
    assert.throws(()=>item.run(()=>({})),TypeError)
    assert.throws(()=>item.run(()=>Object.freeze(Object.assign(new Box(),{n:1}))),TypeError)
  }
})

test('an inner class reference keeps its original static brand after reassignment',async()=>{
  const source='class Item{static #n=1;static #tick(){}step(){Item.#n+=1;Item.#tick();return Item.#n}}'
  const text=await emit(source)
  assert.match(text,/__privateSet\(_Item, _n, __privateGet\(_Item, _n\) \+ 1\);/)
  for(const minify of [false,true]){
    assert.equal(run(source+'let obj=new Item();Item=null;return obj.step()','es2019',minify),2)
    const shadow='class Item{static #n=1;step(Item){Item.#n+=1}}new Item().step({})'
    assert.throws(()=>run(shadow,'es2019',minify),TypeError)
  }
})

test('empty private method bodies keep their generator and async modifiers',async()=>{
  const source='class Box{*#items(){} async #load(){} static async *#all(){} items(){return this.#items()} load(){return this.#load()} static all(){return this.#all()}}'
  const text=await emit(source,'es2020')
  assert.match(text,/items_fn = function\* ?\(\)/)
  assert.match(text,/load_fn = async function\(\)/)
  assert.match(text,/all_fn = async function\* ?\(\)/)
  const Box=run(source+'return Box','es2020')
  const instance=new Box()
  assert.deepEqual(instance.items().next(),{done:true,value:undefined})
  assert.equal(await instance.load(),undefined)
  assert.deepEqual(await Box.all().next(),{done:true,value:undefined})
  assert.throws(()=>Box.all.call({}),TypeError)
})

test('private getters and setters cannot be interchanged or bypass receiver checks',()=>{
  const source='class C{get #a(){return this.x}set #b(v){this.x=v}first(){++this.#a}second(){this.#b++}}return C'
  const C=run(source)
  assert.throws(()=>new C().first(),TypeError)
  assert.throws(()=>new C().second(),TypeError)
  assert.equal(run('let __privateWrapper=71;class C{#count=3;step(){this.#count++;return this.#count}}return new C().step()+__privateWrapper'),75)
})

test('call receivers remain distinct across reentry and parameter names do not capture temporaries',()=>{
  const source='class Cell{#x=3;add(get,_a){get().#x+=_a()}read(){return this.#x}}return Cell'
  for(const minify of [false,true]){
    const Cell=run(source,'es2019',minify)
    const a=new Cell(),b=new Cell()
    let calls=0
    a.add(()=>{calls++;return a},()=>{b.add(()=>b,()=>4);return 5})
    assert.equal(calls,1)
    assert.deepEqual([a.read(),b.read()],[8,7])
    assert.throws(()=>a.add(()=>null,()=>{throw Error('must be skipped')}),TypeError)
  }
})
