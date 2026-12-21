import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function rejected(input, text, column) {
  assert.throws(()=>Function(input),SyntaxError,input)
  assert.throws(()=>transformSync(input),error=>{
    const diagnostic=error.errors[0]
    assert.equal(diagnostic.text,text,input)
    if(column!==undefined) assert.equal(diagnostic.location.column,column,input)
    return true
  })
}

test('constructor and prototype early errors use the literal property name',()=>{
  for(const [modifier,reason] of [['get ','a getter'],['set ','a setter'],['*','a generator'],['async ','an async function'],['async *','an async function']]){
    for(const name of ['constructor','"constructor"','"constr\\u0075ctor"']){
      const input='class C { '+modifier+name+(modifier==='set '?'(v){}':'(){}')+' }'
      rejected(input,'Class constructor cannot be '+reason,10+modifier.length)
    }
  }
  rejected('class C { "constructor"(){} constructor(){} }','Classes cannot contain more than one constructor',28)
  rejected('class C { static "prototype"(){} }','Invalid static method name "prototype"',17)
  rejected('class C { static prototype=1 }','Invalid field name "prototype"',17)
  rejected('class C { static constructor }','Invalid field name "constructor"',17)
  rejected('class C { #constructor }','Invalid field name "#constructor"',10)
  rejected('class C { #\\u0063onstructor(){} }','Invalid method name "#constructor"',10)
  for(const source of ['class C { static constructor(){} constructor(){} }','class C { get ["constructor"](){} }',
    'class C { ["constructor"]=1; static ["prototype"](){} }','class C { prototype(){} }',
    'class A{} class B extends A { "constructor"(){ super() } }']){
    assert.doesNotThrow(()=>Function(transformSync(source).code),source)
  }
})

test('private environments permit forward references, shadowing and outer captures',()=>{
  const code=`
    class Outer {
      test(o) { return #id in o }
      make() {
        return class Inner {
          read(o) { return [o.#id, this.#id, o.#outer] }
          #id=3
        }
      }
      #id=2
      #outer=4
      capture() { return class { get(o){return o?.#outer} } }
    }
    const a=new Outer
    const Inner=a.make(), b=new Inner
    const Reader=a.capture()
    let escaped=false
    try { b.read(a) } catch(e) { escaped=e instanceof TypeError }
    return [a.test(a),a.test(b),escaped,new Reader().get(a)]
  `
  for(const minifySyntax of [false,true]) {
    assert.deepEqual(Function(transformSync(code,{minifySyntax}).code)(),[true,false,true,4])
  }
  const missing='Private name "#x" must be declared in an enclosing class'
  rejected('this.#x',missing,5)
  rejected('o?.#x',missing,3)
  rejected('#x in obj',missing,0)
  rejected('class A {#x} class B { y=this.#x }',missing)
  rejected('class C extends (obj.#x) { #x }',missing)
  rejected('class C { m(){ return class { #x } } y=this.#x }',missing)
  assert.doesNotThrow(()=>transformSync('class A { m(o){ return class B extends (o.#x) { #x } } #x }'))
})

test('private declarations share a namespace, allowing only a matching accessor pair',()=>{
  const duplicate='The symbol "#x" has already been declared'
  for(const members of ['#x; #x','static #x; #x','get #x(){} static set #x(v){}','#x(){} #x',
    'set #x(v){} set #x(v){}','get #x(){} set #x(v){} #x','get #x(){} get #x(){}']){
    rejected('class C { '+members+' }',duplicate)
  }
  assert.throws(()=>transformSync('class C { #x; #\\u0078 }'),error=>{
    const [d]=error.errors
    assert.equal(d.text,duplicate)
    assert.equal(d.location.column,14)
    assert.equal(d.location.length,7)
    assert.equal(d.notes[0].text,'The symbol "#x" was originally declared here:')
    assert.equal(d.notes[0].location.column,10)
    return true
  })
  for(const members of ['get #x(){} set #x(v){}','static set #x(v){} static get #x(){}']){
    assert.doesNotThrow(()=>transformSync('class C { '+members+' }'))
  }
})

test('private names have restricted syntax even when a declaration exists',()=>{
  rejected('#x','Expected "in" but found end of file')
  rejected('({#x:1})','Expected identifier but found "#x"')
  rejected('class C extends B { #x; m(){ super.#x } }','Expected identifier but found "#x"')
  for(const expr of ['this.#x','this?.#x','((this.#x))']){
    rejected('class C { #x; m(){ delete '+expr+' } }','Deleting the private name "#x" is forbidden')
  }
  rejected('class C { #x; m(){ for (#x in this); } }','Unexpected "#x"')
  rejected('class C { #x; #y; m(){ return #x in #y in this } }','Unexpected "#y"')
  for(const expr of ['delete (0,this.#x)','delete this.#x.y','delete this.#x()','#x in (#x in this)','(#x in this) && this.#x']){
    assert.doesNotThrow(()=>transformSync('class C { #x; m(){ '+expr+' } }'))
  }
})

test('field initializers and static blocks inherit arguments through arrows only',()=>{
  for(const element of ['x=arguments','x=()=>arguments','x=({arguments})','static { arguments }',
    'static { class Child { [arguments](){} } }','x=class { [arguments] }']){
    rejected('class C { '+element+' }','Cannot access "arguments" here:')
  }
  for(const element of ['x=function(){return arguments}','x={m(){return arguments}}','[arguments]=1',
    'x=obj.arguments','x=class { arguments=1 }','static { (()=>{return 1})() }']){
    const source='class C { '+element+' }'
    assert.doesNotThrow(()=>Function(transformSync(source).code),source)
  }
  rejected('class C { static { return 1 } }','A return statement cannot be used here:')
  rejected('class C { static { await } }','The keyword "await" cannot be used here:')
  rejected('class C { static { yield } }','"yield" is a reserved word and cannot be used in strict mode')
})

test('private warnings distinguish a read, a write, a compound update and a brand check',()=>{
  const source='class C { get #a(){} set #b(v){} #f(){} m(o){ o.#a=1; o.#b+=1; ++o.#f; o.#b=1; return #b in o } }'
  const {warnings}=transformSync(source)
  assert.deepEqual(warnings.map(w=>[w.id,w.text]),[
    ['private-name-will-throw','Writing to getter-only property "#a" will throw'],
    ['private-name-will-throw','Reading from setter-only property "#b" will throw'],
    ['private-name-will-throw','Writing to read-only method "#f" will throw']
  ])
  assert.equal(transformSync('class C { get #x(){} m(){this.#x=1} set #x(v){} }').warnings.length,0)
})

test('private identifiers use normalized names and original byte positions',()=>{
  for(const [input,text,column,size] of [
    ['class π { #\\u0020oo }','Invalid identifier: "# oo"',11,9],
    ['class π { #fo\\u0020 }','Invalid identifier: "#fo "',11,9],
    ['class π { #𠀀; #\\u{20000} }','The symbol "#𠀀" has already been declared',18,10],
  ]) {
    rejected(input,text,column)
    assert.throws(()=>transformSync(input),error=>{
      assert.equal(error.errors[0].location.length,size,input)
      return true
    })
  }
  assert.doesNotThrow(()=>transformSync('class π { #𠀀; m(){ return this.#\\u{20000} } }'))
})

test('shortened class keys preserve constructor, prototype and implicit field terminators',()=>{
  const print=src=>transformSync(src,{minifySyntax:true}).code
  assert.equal(print('class C { ["x"]\ny=1 }'),'class C {\n  x;\n  y = 1;\n}\n')
  assert.equal(print('class C { ["constructor"](){} }'),'class C {\n  ["constructor"]() {\n  }\n}\n')
  assert.equal(print('class C { static ["constructor"](){} }'),'class C {\n  static constructor() {\n  }\n}\n')
  assert.equal(print('class C { static ["prototype"](){} }'),'class C {\n  static ["prototype"]() {\n  }\n}\n')
  assert.equal(print('class C { static {} ["prototype"]=1 }'),'class C {\n  prototype = 1;\n}\n')
  assert.equal(print('class C { #f(){} g(){return this.#f()} }'),'class C {\n  #f() {\n  }\n  g() {\n    return this.#f();\n  }\n}\n')
  for(const minifyWhitespace of [true,false]){
    const src='class C { ["constructor"]=7;["x"]\ny=2; ["-1"]=3; ["01"]=4; static ["constructor"]=5 } const c=new C;return [c.constructor,c.x,c.y,c[-1],c["01"],C.constructor]'
    assert.deepEqual(Function(transformSync(src,{minifySyntax:true,minifyWhitespace}).code)(),[7,undefined,2,3,4,5])
  }
})

test('accessor arity counts parameters rather than bound names',()=>{
  rejected('class C { get #x(a){} }','Getter "#x" must have zero arguments',17)
  rejected('class C { set #x(a,b){} }','Setter "#x" must have exactly one argument',19)
  rejected('class C { set #x(){} }','Setter "#x" must have exactly one argument',14)
  rejected('({get [key](a){}})','Getter property must have zero arguments')
  assert.doesNotThrow(()=>transformSync('class C { set #x({a,b}={a:1,b:2}){} get #x(){} }'))
  assert.doesNotThrow(()=>transformSync('class C { set value(x=(function(a,b){})){} }'))
})

test('private warning severity honors logOverride',()=>{
  const input='class C { get #x(){} m(){this.#x=1} }'
  const id='private-name-will-throw'
  assert.deepEqual(transformSync(input,{logOverride:{[id]:'silent'}}).warnings,[])
  assert.throws(()=>transformSync(input,{logOverride:{[id]:'error'}}),error=>{
    assert.equal(error.errors[0].id,id)
    assert.equal(error.errors[0].text,'Writing to getter-only property "#x" will throw')
    return true
  })
})

test('destructuring and for-of targets write a private member without reading it',()=>{
  const body='m(o){ [o.#x]=[1]; ({v:o.#x}=obj); for(o.#x of xs); }'
  assert.deepEqual(transformSync('class C { set #x(v){} '+body+' }').warnings,[])
  assert.deepEqual(transformSync('class C { get #x(){} '+body+' }').warnings.map(w=>w.text),[
    'Writing to getter-only property "#x" will throw',
    'Writing to getter-only property "#x" will throw',
    'Writing to getter-only property "#x" will throw',
  ])
  const read='class C { set #x(v){} m(o){ [a=o.#x]=[]; ({[o.#x]:b}=obj); } }'
  assert.deepEqual(transformSync(read).warnings.map(w=>w.text),[
    'Reading from setter-only property "#x" will throw',
    'Reading from setter-only property "#x" will throw',
  ])
})
