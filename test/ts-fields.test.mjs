import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from '../index.mjs'

const ts = value => ({loader:'ts',tsconfigRaw:{compilerOptions:{useDefineForClassFields:value}}})
function run(source,value=false,opts={}){
  const {code}=transformSync(source,{...ts(value),...opts})
  assert.doesNotMatch(code,/__rb_params/)
  return Function(code)()
}

test('assignment invokes inherited setters and omits uninitialized public fields',()=>{
  const source=`
    const events=[];
    class B { set n(x){events.push(x)} static set s(x){events.push(x)} }
    class D extends B {
      n:number=42; missing!:string; static s=7; static absent?:number;
      constructor(){super();events.push("body")}
    }
    const d=new D;
    return [events,Object.keys(d),Object.keys(D)];
  `
  for(const target of ['esnext','es2015'])for(const minify of [true,false]){
    assert.deepEqual(run(source,false,{target,minify}),[[7,42,'body'],[],[]])
    assert.deepEqual(run(source,true,{target,minify}),[['body'],['n','missing'],['s','absent']])
  }
})

test('parameter properties run after defaults and before ordinary initializers',()=>{
  const input=`
    const events=[];
    class C {
      y=(events.push("field"),this.x+1);
      constructor(public readonly x:number=(events.push("default"),41)){
        events.push("body");
      }
    }
    const c=new C;
    return [events,c.x,c.y,Object.keys(c),C.length];
  `
  for(const target of ['esnext','es2015']) {
    assert.deepEqual(run(input,false,{target}),[['default','field','body'],41,42,['x','y'],0])
  }
})

test('derived parameter properties follow each successful super call exactly once',()=>{
  const src=`
    const events=[];
    class Base {constructor(tag){events.push(tag)}set value(n){events.push(n);this.n=n}}
    class Child extends Base {
      result=(events.push('field'),this.n+1);
      constructor(public value=41, early=false){
        events.push('before');
        if(early) return super('early');
        { const value=99; super('normal') }
        events.push(this.result);
      }
    }
    const normal=new Child(),early=new Child(1,true);
    return [events,normal.result,early.result];
  `
  assert.deepEqual(run(src),[['before','normal',41,'field',42,'before','early',1,'field'],42,2])
})

test('parameter properties without other fields survive and comments cannot synthesize a property',()=>{
  const src=`
    class Empty {constructor(x){/*__rb_params x */}}
    class Holder {constructor(private x:number,public y=3){}}
    class Base {set x(v){this.seen=v}}
    class D extends Base{constructor(readonly x:number){super()}}
    return [Object.keys(new Empty(0)),Object.entries(new Holder(2)),new D(4).seen];
  `
  assert.deepEqual(run(src),[[],[['x',2],['y',3]],4])
})

test('computed keys, private fields and static blocks preserve evaluation order',()=>{
  const src=`
    const log=[],key=n=>(log.push(n),n);
    class C{
      [key("omitted")]:number;
      static [key("static")]=key("s1");
      static {log.push(this.static)}
      #value=key("private");
      [key("public")]=this.#value;
      static [key("last")]:number;
    }
    const c=new C;
    return [log,Object.keys(c),Object.keys(C),c.public]
  `
  assert.deepEqual(run(src),[['omitted','static','public','last','s1','s1','private'],['public'],['static'],'private'])
})

test('assignment strips index signatures without changing JS or define semantics',()=>{
  assert.equal(transformSync('class C { [key: string]: number; x!:number }',ts(false)).code,'class C {\n}\n')
  const source='class B{set x(n){throw n}}class D extends B{x=42}return new D().x'
  assert.equal(run(source,false,{loader:'js'}),42)
  assert.equal(run(source,true),42)
})

test('simple parameter and literal assignments need no generated class wrapper',()=>{
  for(const [source,expected] of [
    ['class Foo { constructor(public x) {} }','class Foo {\n  constructor(x) {\n    this.x = x;\n  }\n}\n'],
    ['class Foo { foo: number = 0 }','class Foo {\n  constructor() {\n    this.foo = 0;\n  }\n}\n'],
    ['class A extends B { x=1 }','class A extends B {\n  constructor() {\n    super(...arguments);\n    this.x = 1;\n  }\n}\n'],
    ['class A extends B { x=1; constructor(){foo();super(1)} }',
      'class A extends B {\n  constructor() {\n    foo();\n    super(1);\n    this.x = 1;\n  }\n}\n'],
  ]) assert.equal(transformSync(source,ts(false)).code,expected)
})

test('assignment evaluates computed keys once and coerces only when writing',()=>{
  const source=`
    const log=[];
    const key=name=>(log.push(name),{[Symbol.toPrimitive](){log.push("write "+name);return name}});
    class C{[key("omitted")]:number; [key("x")]=1}
    log.push("before");
    new C; new C;
    return log;
  `
  assert.deepEqual(run(source),['omitted','x','before','write x','write x'])
  assert.throws(()=>transformSync('class C { [key: string: number }',ts(false)),SyntaxError)
})

test('assignment mode retains an auto-accessor even without an initializer',()=>{
  assert.deepEqual(run(`
    class A { accessor value: number }
    const item=new A
    const descriptor=Object.getOwnPropertyDescriptor(A.prototype,"value")
    item.value=42
    return [typeof descriptor?.get,typeof descriptor?.set,item.value,Object.hasOwn(item,"value")]
  `),['function','function',42,false])
})
