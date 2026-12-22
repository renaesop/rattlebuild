import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printBundle,transformSync} from '../index.mjs'

function print(source,file='app.js',target='es2017'){
  return printBundle({files:{[file]:source},entryPoints:[file],target,bundle:false,write:false}).outputFiles[0].text
}

test('initialize the private brand on the value returned by super before user assignments',()=>{
  const source='class Cell extends Parent {#value;constructor(input){super(input);this.#value=input.read()} get(){return this.#value}}'
  assert.equal(print(source), 'var _value;\nclass Cell extends Parent {\n  constructor(input) {\n    super(input);\n    __privateAdd(this, _value);\n    __privateSet(this, _value, input.read());\n  }\n  get() {\n    return __privateGet(this, _value);\n  }\n}\n_value = new WeakMap();\n')
  const events=[]
  const result={}
  class Parent {constructor(input){events.push('super');if(input.fail)throw Error('stop');return result}}
  const Cell=Function('Parent',transformSync(source+';return Cell',{target:'es2017'}).code)(Parent)
  const input={read(){events.push('read');return 9}}
  assert.throws(()=>new Cell({...input,fail:true}),/stop/)
  assert.equal(new Cell(input),result)
  assert.equal(Cell.prototype.get.call(result),9)
  assert.throws(()=>Cell.prototype.get.call({}),TypeError)
  assert.throws(()=>new Cell(input),TypeError)
  assert.deepEqual(events,['super','super','read','super'])
})

test('direct field reads and arrows keep their class home object and receiver',async()=>{
  const source='let make=async()=>class extends Base{value=super.x;read=()=>super.x}'
  assert.equal(print(source),'let make = async () => class extends Base {\n  constructor() {\n    super(...arguments);\n    __publicField(this, "value", super.x);\n    __publicField(this, "read", () => super.x);\n  }\n};\n')
  class Base {constructor(n){this.n=n}get x(){return this.n}}
  const make=Function('Base',transformSync(source+';return make',{target:'es2017'}).code)(Base)
  const Derived=await make()
  const instance=new Derived(8)
  assert.equal(instance.value,8)
  assert.equal(instance.read.name,'read')
  Object.setPrototypeOf(Derived.prototype,{get x(){return this.n*2}})
  assert.equal(instance.read.call({n:1}),16)
})

test('computed names in returned classes capture the converted key once per invocation',async()=>{
  const source='class Derived extends Base { async make(){return class{[super.key]=5}} other=async()=>class{[super.key]=7} }'
  const code=print(source)
  assert.equal(code.match(/var _a;\s+return _a = super\.key, class \{/g)?.length,2)
  const events=[]
  class Base {get key(){events.push('get');if(this.fail)throw Error('stop');return this.k}}
  const Derived=Function('Base',transformSync(source+';return Derived',{target:'es2017'}).code)(Base)
  const value=new Derived()
  const symbol=Symbol()
  value.k={[Symbol.toPrimitive](hint){events.push(hint);return symbol}}
  const A=await value.make()
  const B=await value.other.call({})
  assert.equal(value.other.name,'other')
  assert.deepEqual(events,['get','string','get','string'])
  value.k='fresh'
  const C=await value.make()
  assert.equal(new A()[symbol],5)
  assert.equal(new B()[symbol],7)
  assert.equal(new C().fresh,5)
  assert.deepEqual(events,['get','string','get','string','get'])
  value.fail=true
  await assert.rejects(value.make(),/stop/)
  await assert.rejects(value.other(),/stop/)
})

test('a derived constructor arrow reads this before evaluating the computed super key',async()=>{
  const source='class D extends Base{constructor(effect){const read=async()=>super[effect()];const pending=read();super();this.pending=pending}};return D'
  const D=Function('Base',transformSync(source,{target:'es2016'}).code)(class {})
  const events=[]
  const object=new D(()=>events.push('computed'))
  await assert.rejects(object.pending,ReferenceError)
  assert.deepEqual(events,[])
})

test('optional chain slots ignore later siblings but protect the whole enclosing function',()=>{
  const sibling='function read(a){return a.x?.y}function keep(_a){return _a}'
  assert.equal(print(sibling),'function read(a) {\n  var _a;\n  return (_a = a.x) == null ? void 0 : _a.y;\n}\nfunction keep(_a) {\n  return _a;\n}\n')
  const source='function read(_a,obj){const value=obj.x?.y;const _b=5;return [value,_a,()=>_b+_c]}let _c=7;return read'
  const read=Function(transformSync(source,{target:'es2017'}).code)()
  const [value,a,sum]=read(3,{x:{y:8}})
  assert.deepEqual([value,a,sum()],[8,3,12])
})

test('nested method defaults and returned setter arrows use their own home object',async()=>{
  const source=`
    class OuterBase { get value(){return 1} }
    class InnerBase { get value(){return this.id} }
    class Outer extends OuterBase {
      async build(){
        await 0
        return [
          class extends InnerBase { read(input=()=>super.value){return input()} },
          { __proto__: {set value(v){this.saved=v}},
            setter(callback=async v=>super.value=await v){return callback} }
        ]
      }
    }
    return new Outer().build()
  `
  for(const minify of [false,true]){
    const [Inner,object]=await Function(transformSync(source,{target:'es2016',minify}).code)()
    assert.equal(Inner.prototype.read.call({id:23}),23)
    const receiver={}
    const write=object.setter.call(receiver)
    assert.equal(await write.call({id:19},31),31)
    assert.deepEqual(receiver,{saved:31})
    assert.equal(object.saved,undefined)
    await assert.rejects(write(Promise.reject(Error('denied'))),/denied/)
    assert.equal(receiver.saved,31)
  }
})

test('derived arrows reject before running either a computed key or an awaited assignment RHS',async()=>{
  const source=`
    class Derived extends Base {
      constructor(effect) {
        const write=async()=>super.key=await effect()
        const assign=async()=>super[await effect()]=await effect()
        const pending=[write(),assign()]
        super()
        this.pending=pending
        this.write=write
      }
    }
    return Derived
  `
  for(const minify of [false,true]){
    const events=[]
    class Base {set key(value){events.push(['set',value]);this.saved=value}}
    const Derived=Function('Base',transformSync(source,{target:'es2016',minify}).code)(Base)
    const instance=new Derived(()=>{events.push('effect');return 12})
    await Promise.all(instance.pending.map(p=>assert.rejects(p,ReferenceError)))
    assert.deepEqual(events,[])
    assert.equal(await instance.write.call({}),12)
    assert.equal(instance.saved,12)
    assert.deepEqual(events,['effect',['set',12]])
  }
})

test('literal super keys use the field receiver and class keys stop on failed conversion',async()=>{
  const source=`
    class Child extends Parent {
      first=super["value"]
      later=()=>super[0]
      make(){return class { [super["left"]]=1; [super.right]=2 }}
    }
    return Child
  `
  const text=print(source)
  assert.match(text,/__publicField\(this, "first", super\["value"\]\);/)
  assert.match(text,/var _a, _b;\s+return _a = super\["left"\], _b = super\.right, class/)
  const events=[]
  class Parent {
    constructor(){this.tag='before'}
    get value(){return this.tag}
    get 0(){return this.tag}
    get left(){events.push('left');return this.key}
    get right(){events.push('right');return 'b'}
  }
  for(const target of ['es2016','es2017']){
    const Child=Function('Parent',transformSync(source,{target}).code)(Parent)
    const obj=new Child()
    obj.tag='after'
    assert.deepEqual([obj.first,obj.later.call({})],['before','after'])
    assert.throws(()=>obj.make.call({key:{toString(){throw Error('conversion')}}}),/conversion/)
    assert.deepEqual(events.splice(0),['left'])
    const Nested=obj.make.call({key:'a'})
    assert.deepEqual(events.splice(0),['left','right'])
    assert.deepEqual({...new Nested()},{a:1,b:2})
  }
})
