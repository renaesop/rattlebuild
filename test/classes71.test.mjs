import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printBundle,printParsed,transformSync} from '../index.mjs'

const assign={compilerOptions:{useDefineForClassFields:false}}
function print(source,target='es2022',ts=false){
  const file=ts?'entry.ts':'entry.js'
  return printBundle({target,files:{[file]:source},entryPoints:[file],write:false,bundle:false,
    ...(ts?{tsconfigRaw:assign}:{})}).outputFiles[0].text
}

test('private auto-accessors and their backing slots stay distinct from public names',()=>{
  const source='class Cell{accessor #value=2; read(){return this.#value} set(v){this.#value=v}}'
  const text=print('class Cell{accessor #value=2}')
  assert.match(text,/#_value = 2;\s+get #value\(\) \{\s+return this\.#_value;/)
  assert.match(text,/set #value\(_\) \{\s+this\.#_value = _;/)
  for(const minify of [false,true]){
    const Cell=Function(transformSync(source+';return Cell',{target:'es2022',minify}).code)()
    const a=new Cell(),b=new Cell()
    a.set(42)
    assert.deepEqual([a.read(),b.read()],[42,2])
    assert.throws(()=>a.read.call({}),TypeError)
    assert.throws(()=>a.set.call({},1),TypeError)
    assert.deepEqual(Object.keys(a),[])
  }
})

test('class keys are converted once before static initializers, including symbol keys',()=>{
  const source='class Store{accessor [first]=1;static accessor [last]=2;accessor #v=8}'
  const text=print(source)
  assert.match(text,/var _a, _b;\s+class Store \{\s+#a = 1;\s+get \[_b = first\]/)
  assert.match(text,/static #b = 2;\s+static get \[_a = last\]/)
  for(const target of ['es2022','es2021']){
    const events=[],symbol=Symbol()
    const create=Function('first','last',transformSync(source+';return Store',{target}).code)
    const first={[Symbol.toPrimitive](hint){events.push(['first',hint]);return symbol}}
    const last={[Symbol.toPrimitive](hint){events.push(['last',hint]);return 'count'}}
    const Store=create(first,last)
    assert.deepEqual(events,[['first','string'],['last','string']])
    const one=new Store()
    assert.deepEqual([++one[symbol],new Store()[symbol],Store.count++],[2,1,2])
    class Child extends Store {}
    assert.throws(()=>Child.count,TypeError)
    const descriptor=Object.getOwnPropertyDescriptor(Store.prototype,symbol)
    assert.deepEqual([descriptor.enumerable,descriptor.configurable],[false,true])
    assert.throws(()=>descriptor.get.call({}),TypeError)
    assert.equal(events.length,2)
    assert.throws(()=>create({toString(){throw Error('stop')}},last),/stop/)
    assert.equal(events.length,2)
  }
})

test('TS assignment fields run in order with native and lowered auto-accessors',()=>{
  const source='class Row{accessor item=initial; seen=later}class Label{static accessor name=initial;static value=later}'
  for(const target of ['esnext','es2022','es2021']){
    const text=print(source,target,true)
    assert.match(text,/__privateAdd\(this, _item, initial\);\s+this.seen = later;/)
    if(target==='esnext')assert.match(text,/static accessor name = initial;\s+static \{\s+this.value = later;/)
    if(target==='es2022')assert.match(text,/static #name = initial;/)
    if(target==='es2021')assert.match(text,/__privateAdd\(Label, _name, initial\);\s+Label.value = later;/)
    const options={target,loader:'ts',tsconfigRaw:assign,supported:{decorators:false}}
    const code=transformSync(source+';return [Row,Label]',options).code
    const [Row,Label]=Function('initial','later',code)(5,6)
    const events=[]
    Object.defineProperty(Row.prototype,'seen',{set(value){events.push([this.item,value])}})
    const row=new Row()
    assert.deepEqual(events,[[5,6]])
    assert.deepEqual([row.item,Label.name,Label.value],[5,5,6])
    assert.equal(Object.hasOwn(row,'seen'),false)
  }
})

test('older targets allocate distinct weak storage and retain class and private brands',()=>{
  const source='class Cell{accessor field=1;accessor #secret=2;static accessor version=3}'
  const text=print(source,'es2021')
  assert.match(text,/var _field, __secret, _Cell_instances, secret_get, secret_set, _version;/)
  assert.match(text,/__privateAdd\(this, _Cell_instances\);\s+__privateAdd\(this, _field, 1\);\s+__privateAdd\(this, __secret, 2\);/)
  assert.match(text,/__privateAdd\(Cell, _version, 3\);/)
  const Cell=Function(transformSync(source+';return Cell',{target:'es2021'}).code)()
  const d=Object.getOwnPropertyDescriptor(Cell.prototype,'field')
  const item=new Cell()
  assert.equal(d.get.call(item),1)
  assert.throws(()=>d.set.call({},9),TypeError)
  assert.throws(()=>d.get.call(Object.create(item)),TypeError)
})

test('tagged private methods distinguish a reference from the value of a comma expression',async()=>{
  const options={target:'es2015',minifySyntax:true}
  const bound='class Node{#tag(){return this.#tag`bound`}}'
  const bare='class Node{#tag(){return (0,this.#tag)`bare`}}'
  assert.match((await printParsed(bound,options)).code,/_Node_instances = new WeakSet\(\), tag_fn = function\(\) \{\s+return __privateMethod\(this, _Node_instances, tag_fn\)\.bind\(this\)`bound`;/)
  assert.match((await printParsed(bare,options)).code,/return __privateMethod\(this, _Node_instances, tag_fn\)`bare`;/)
  const source=`
    class Value {
      #who(){return this}
      #bound(){return this.#who\`hello\`}
      #detached(){return (0,this.#who)\`world\`}
      first(){return this.#bound()}
      second(){return this.#detached()}
    }
    return Value
  `
  for(const minify of [false,true]){
    const Value=Function(transformSync(source,{target:'es2015',minify}).code)()
    const item=new Value()
    assert.equal(item.first(),item)
    assert.equal(item.second(),undefined)
    assert.throws(()=>item.first.call({}),TypeError)
  }
})

test('anonymous class storage preserves inferred names and observes later outer reassignment',()=>{
  const source=`
    let Store = class {
      #entry
      #choose(){return this}
      static #selected
      static #select(){return this}
      save(){this.#entry=this.#choose();Store.#selected=Store.#select()}
      read(){return this.#entry}
      static current(){return this.#selected}
    }
  `
  const code=print(source,'es2020')
  assert.match(code,/let Store = \(_a = class \{/)
  assert.match(code,/__privateSet\(this, _entry, __privateMethod\(this, _Store_instances, choose_fn\)\.call\(this\)\);/)
  assert.match(code,/__privateMethod\(_a2 = Store, _Store_static, select_fn\)\.call\(_a2\)/)
  for(const minifySyntax of [false,true]){
    const result=transformSync(source+';return [Store,value=>Store=value]',{target:'es2020',minifySyntax})
    const [Store,rebind]=Function(result.code)()
    assert.equal(Store.name,'Store')
    const first=new Store()
    first.save()
    assert.equal(first.read(),first)
    assert.equal(Store.current(),Store)
    assert.throws(()=>Store.current.call({}),TypeError)
    const second=new Store()
    rebind(class Other {})
    assert.throws(()=>second.save(),TypeError)
    assert.equal(second.read(),second)
    assert.equal(Store.current(),Store)
    rebind(Store)
    second.save()
  }
})
