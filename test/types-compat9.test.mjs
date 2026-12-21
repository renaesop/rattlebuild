import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const options = (define,target='esnext',minify=false) => ({
  loader:'ts', target, minify,
  tsconfigRaw:{compilerOptions:{useDefineForClassFields:define}}
})

test('conditional super calls initialize parameter properties in the constructor scope',()=>{
  const source=`
    const seen=[];
    class Base {
      constructor(n){seen.push(n)}
      set args(value){seen.push(value)}
    }
    class Item extends Base {
      data:number=9;
      constructor(public args:number,early:boolean) {
        const __super=4;
        if(early)return super(__super);
        {const args=88;super(args)}
      }
    }
    const a=new Item(1,true),b=new Item(2,false);
    return [seen,a.args,b.args,a.data,b.data]
  `
  for(const target of ['esnext','es2015'])for(const minify of [false,true]){
    assert.deepEqual(Function(transformSync(source,options(true,target,minify)).code)(),[[4,88],1,2,9,9])
    assert.deepEqual(Function(transformSync(source,options(false,target,minify)).code)(),[[4,1,88,2],undefined,undefined,9,9])
  }
})

test('class initializers never run for a method named super',()=>{
  const source=`
    let count=0;
    class B {}
    class C extends B {
      x=++count;
      constructor(public value:number) {
        super();
        const obj={super(){return 7}};
        this.y=obj.super();
      }
    }
    const c=new C(42);
    return [count,c.x,c.y,c.value]
  `
  for(const define of [true,false]){
    assert.deepEqual(Function(transformSync(source,options(define,'es2015')).code)(),[1,1,7,42])
  }
})

test('parameter property setters can call private methods before public field assignments',()=>{
  const source=`
    const log=[];
    class C {
      #save(v){log.push(v)}
      set value(v){this.#save(v)}
      field=log.push('field');
      constructor(public value:number){}
    }
    new C(42);
    return log
  `
  assert.deepEqual(Function(transformSync(source,options(false,'es2015')).code)(),[42,'field'])
})

test('branching super calls on literal fields avoid a class wrapper',()=>{
  const src='class A extends B { x=1; constructor(ok:boolean){if(ok)super(1);else super(2)} }'
  assert.equal(transformSync(src,options(false)).code,`class A extends B {
  constructor(ok) {
    var __super = (...args) => {
      super(...args);
      this.x = 1;
      return this;
    };
    if (ok) __super(1);
    else __super(2);
  }
}
`)
  assert.throws(()=>transformSync('class A extends B { constructor(public x:number){super(;} }',options(false)),SyntaxError)
})

test('computed auto-accessors retain the required separator after type erasure',()=>{
  assert.equal(transformSync('class C { accessor [key]!: string }',options(true)).code,'class C {\n  accessor [key];\n}\n')
})

test('a nested derived constructor does not initialize the enclosing instance',()=>{
  const source=`
    let runs=0;
    class Base {}
    class Outer extends Base {
      count = ++runs;
      constructor(public value:number){
        class Inner extends Base {constructor(){super()}}
        new Inner();
        super();
      }
    }
    const x=new Outer(42);
    return [x.count,x.value,runs]
  `
  for(const define of [true,false]){
    assert.deepEqual(Function(transformSync(source,options(define,'es2015')).code)(),[1,42,1])
  }
})

test('native private field declarations keep their brand and literal assignment order',()=>{
  const source='class A extends B { #x=1; y=2; constructor(){super()} }'
  assert.equal(transformSync(source,options(false)).code,`class A extends B {
  constructor() {
    super();
    this.#x = 1;
    this.y = 2;
  }
  #x;
}
`)
  assert.deepEqual(Function(transformSync(`
    class B {set y(v){this.seen=[v,this.read()]}}
    class C extends B {#x=1; y=2; read(){return this.#x}}
    return new C().seen
  `,options(false)).code)(),[2,1])
})

test('typed constructor calls without an argument list survive type erasure',()=>{
  const ts={loader:'ts'}
  assert.equal(transformSync('new Box<string>\nnew NS.Item<Map<A,B>>',ts).code,'new Box();\nnew NS.Item();\n')
  assert.equal(transformSync('new Box<string> x',ts).code,'new Box() < string > x;\n')
  assert.equal(transformSync('new Box<string>(1).value',ts).code,'new Box(1).value;\n')
  assert.equal(transformSync('new Box<string>\n(1)',ts).code,'new Box(1);\n')
})

test('a conditional separator before an arrow is distinct from a TS return type',()=>{
  const source=`
    let b=0;
    const left=true ? (b=3) : d => d+4;
    const right=false ? (b=7) : d => d+4;
    const typed=true ? (d):number => d+2 : 0;
    return [b,left,right(2),typed(2)]
  `
  assert.deepEqual(Function(transformSync(source,{loader:'ts'}).code)(),[3,3,6,4])
})

test('a typed parameter requires a complete arrow after the return type',()=>{
  for(const source of ['const f=(v: number): (x) => {}','const f=(v:any): asserts v is (x) => {}']){
    assert.throws(()=>transformSync(source,{loader:'ts'}),/Unexpected ":"/)
  }
  assert.equal(transformSync('const f=(v:number): (x) => {} => {}',{loader:'ts'}).code,'const f = (v) => {\n};\n')
})
