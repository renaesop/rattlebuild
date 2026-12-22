import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

const settings=(src,define,lower)=>({
  files:{'app.ts':src},entryPoints:['app.ts'],bundle:false,write:false,
  tsconfigRaw:{compilerOptions:{useDefineForClassFields:define,experimentalDecorators:true}},
  ...(lower?{supported:{'class-field':false}}:{})
})
const print=(...args)=>printBundle(settings(...args)).outputFiles[0].text
const build=(...args)=>buildSync(settings(...args)).outputFiles[0].text
const source='class Lamp { [ignored];[name]=value;@record [first];@record [last]=next }'
const tail='__decorateClass([\n  record\n], Lamp.prototype, _b, 2);\n__decorateClass([\n  record\n], Lamp.prototype, _a, 2);\n'

test('legacy decorators share cached keys with native and lowered instance fields',()=>{
  assert.equal(print(source,true,false),'var _a, _b;\nclass Lamp {\n  [ignored];\n  [name] = value;\n  [_b = first];\n  [_a = last] = next;\n}\n'+tail)
  assert.equal(print(source,false,false),'var _a, _b, _c;\nignored, _c = name, _b = first, _a = last;\nclass Lamp {\n  constructor() {\n    this[_c] = value;\n    this[_a] = next;\n  }\n}\n'+tail)
  assert.equal(print(source,true,true),'var _a, _b, _c, _d;\n_d = ignored, _c = name, _b = first, _a = last;\nclass Lamp {\n  constructor() {\n    __publicField(this, _d);\n    __publicField(this, _c, value);\n    __publicField(this, _b);\n    __publicField(this, _a, next);\n  }\n}\n'+tail)
})

test('decorator keys are converted at definition exactly once, values are read at construction',()=>{
  const src='let _a=9;class Lamp { @record [key(1)]; @record [key(2)]=value } return [Lamp,_a,n=>value=n]'
  for(const [define,lower] of [[true,false],[true,true],[false,false]]){
    const code=build(src,define,lower)
    const log=[],one=Symbol(),two=Symbol()
    function key(n){
      log.push(n)
      return {[Symbol.toPrimitive](hint){log.push(hint);return n===1?one:two}}
    }
    const [Lamp,local,update]=Function('key','record','value',code)(key,(_,k)=>{log.push(k)},4)
    assert.equal(local,9)
    const a=new Lamp()
    update(7)
    const b=new Lamp()
    assert.equal(a[two],4)
    assert.equal(b[two],7)
    assert.equal(Object.hasOwn(a,one),define)
    assert.deepEqual(log,[1,'string',2,'string',one,two])
  }
})

test('a throwing decorated key aborts evaluation before later keys or decorators',()=>{
  const src='class Lamp { @record [fail]; @record [next()]=x }'
  for(const define of [false,true]){
    const code=build(src,define,true)
    const events=[],failure=new Error('stop')
    const fail={[Symbol.toPrimitive](){events.push('key');throw failure}}
    assert.throws(()=>Function('fail','next','record',code)(fail,()=>events.push('next'),()=>events.push('decorator')),error=>error===failure)
    assert.deepEqual(events,['key'])
  }
})

test('lowering only instance fields can retain native static fields in the same class',()=>{
  const src='class Lamp { value; declare missing; [key()]; declare [never()]; static state; static [tag()]; static declare [never()] }'
  const code=print(src,true,true)
  assert.match(code,/__publicField\(this, "value"\);/)
  assert.match(code,/static state;/)
  assert.match(code,/static \[\(_a = key\(\), tag\(\)\)\];/)
  assert.doesNotMatch(code,/missing|never/)
  for(const define of [false,true]){
    const events=[]
    const key=()=>{events.push('key');return {[Symbol.toPrimitive](){events.push('convert');return 'x'}}}
    const tag=()=>{events.push('tag');return 'label'}
    const Lamp=Function('key','tag',build(src+'return Lamp',define,true))(key,tag)
    const a=new Lamp()
    new Lamp()
    assert.deepEqual(events,define?['key','convert','tag']:['key','tag'])
    assert.equal(Object.hasOwn(a,'x'),define)
    assert.equal(Object.hasOwn(Lamp,'label'),define)
    assert.equal(Object.hasOwn(a,'missing'),false)
  }
  assert.throws(()=>transformSync('class C {declare #x}',{loader:'ts'}),/declare/)
})

test('class-only script imports may share module scope without capturing outer names or receivers',()=>{
  const options={
    files:{'app.ts':'import "./lib";import "./other"',
      'lib.ts':'class Box { id;declare [missing()];[key()];static [tag()]; } send(new Box())',
      'other.ts':'class Other {} send(new Other())'},
    entryPoints:['app.ts'],bundle:true,format:'esm',write:false,supported:{'class-field':false}
  }
  const text=printBundle(options).outputFiles[0].text
  assert.match(text,/var Box = class \{/)
  assert.match(text,/var Other = class \{/)
  assert.doesNotMatch(text,/missing/)
  const values=[]
  Function('send','key','tag',buildSync(options).outputFiles[0].text)(v=>values.push(v),()=>'field',()=>'static')
  assert.equal(values.length,2)
  assert.equal(Object.hasOwn(values[0],'field'),true)
  assert.equal(Object.hasOwn(values[0].constructor,'static'),true)
  for(const src of ['class Box {} send(this)','class Box {[this.key](){}}send(this)','class Box {} send(Other)']){
    const code=buildSync({...options,files:{...options.files,'lib.ts':src}}).outputFiles[0].text
    const out=[]
    Function('send','Other',code)(v=>out.push(v),42)
    if(src.endsWith('(Other)'))assert.equal(out[0],42)
    else assert.notEqual(out[0],globalThis)
  }
})

test('plain instance names leave supported static fields in place even without a computed name',()=>{
  const source='class Lamp { brightness=5; static state=3; static [label()]=this.state }'
  for(const src of [source,'class Lamp { brightness=5; static state=3 }']){
    const code=build(src+'return Lamp',true,true)
    assert.match(code,/static state = 3;/)
    const Lamp=Function('label',code)(()=>'power')
    assert.equal(new Lamp().brightness,5)
    assert.equal(Lamp.state,3)
    if(src===source)assert.equal(Lamp.power,3)
  }
})

test('field initializer identifiers do not capture a constructor parameter',()=>{
  const src='class Lamp { @dec [key]=amount; constructor(amount){this.other=amount} } return new Lamp(5)'
  for(const define of [false,true]){
    const code=build(src,define,true)
    const lamp=Function('dec','key','amount',code)(()=>{},'value',13)
    assert.deepEqual([lamp.value,lamp.other],[13,5])
  }
})
