import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const legacy={loader:'ts',tsconfigRaw:{compilerOptions:{experimentalDecorators:true}}}
const modern={loader:'ts'}
const compile=(src,opts=legacy)=>transformSync(src,opts).code
const execute=(src,opts)=>Function(compile(src,opts))()

test('standard decorators retain their syntax and erase type arguments',()=>{
  assert.equal(compile('@a @b<T>() export class C { @ns.d<string> value!: number; @m #read():void{} }',modern),
    '@a @b() export class C {\n  @ns.d value;\n  @m #read() {\n  }\n}\n')
  assert.equal(compile('x = @a class {}',modern),'x = @a class {\n};\n')
  assert.equal(compile('class C { @f @g static m(){} }',modern),'class C {\n  @f @g static m() {\n  }\n}\n')
})

test('legacy decorator factories evaluate in declaration order and apply in reverse',()=>{
  const source=`
    const events=[];
    function mark(label:string){
      events.push("eval "+label);
      return function(target,key,index){
        events.push("apply "+label+":"+(typeof index==="number"?index:typeof target));
      }
    }
    @mark("outer") @mark("inner")
    class Item {
      @mark("static") static x=1;
      @mark("field") y:number=2;
      @mark("method") run(@mark("param0") a,@mark("param1") b){}
      constructor(@mark("ctor") public n:number){}
    }
    return [events,new Item(42).n];
  `
  for(const target of ['esnext','es2015'])for(const minify of [false,true]){
    assert.deepEqual(execute(source,{...legacy,target,minify}),[[
      'eval field','apply field:object',
      'eval method','eval param0','eval param1','apply param1:1','apply param0:0','apply method:object',
      'eval static','apply static:function',
      'eval outer','eval inner','eval ctor','apply ctor:0','apply inner:function','apply outer:function'
    ],42])
  }
})

test('legacy descriptors, replacement classes and exports retain their live values',async()=>{
  const code=compile(`
    function replace(C){return class extends C{extra=2}}
    function plus(target,key,d){const fn=d.value;d.value=function(n){return fn.call(this,n)+1}}
    @replace export default class Counter {
      base=39;
      @plus add(n:number){return this.base+n}
    }
    export const result=new Counter().add(2)
  `)
  const mod=await import('data:text/javascript,'+encodeURIComponent(code))
  assert.equal(mod.result,42)
  assert.equal(new mod.default().extra,2)
})

test('legacy computed keys are evaluated once, symbols are preserved and bindings avoid collisions',()=>{
  assert.deepEqual(execute(`
    const events=[],sym=Symbol(),__decorateClass=1,__decorateParam=2;
    function key(){events.push('key');return sym}
    function dec(obj,k,d){events.push(k===sym,d.enumerable);return {...d,enumerable:true}}
    class C{@dec [key()](){return 42}}
    return [events,new C()[sym](),Object.getOwnPropertyDescriptor(C.prototype,sym).enumerable]
  `),[['key',true,false],42,true])
})

test('invalid decorator locations fail instead of silently deleting effects',()=>{
  for(const [src,pattern] of [
    ['@d function f(){}',/Decorators are not valid here/],
    ['class C { @d constructor(){} }',/not allowed on class constructors/],
    ['class C { @d #x=1 }',/cannot be used on private identifiers/],
    ['const C=(@d class {})',/cannot be used in expression position/]
  ])assert.throws(()=>compile(src),pattern)
  assert.throws(()=>compile('class C { m(@d a){} }',modern),/Parameter decorators only work/)
  assert.throws(()=>compile('class C { @d static {} }',modern),/Expected ";"/)
  assert.throws(()=>compile('@d?.f class C{}',modern),/does not allow/)
})

test('standard class decorators expose context, replacement and guarded initializers on older targets',()=>{
  const src=`
    const events=[];
    let later;
    function decorate(C,ctx) {
      events.push(ctx.kind,ctx.name);
      later=ctx.addInitializer;
      ctx.addInitializer(function(){events.push(this.answer)});
      return class extends C {static answer=42}
    }
    @decorate class Example {}
    try { later(()=>{}); } catch (e) {events.push(e instanceof TypeError)}
    return [events,Example.answer]
  `
  assert.deepEqual(execute(src,{...modern,target:'es2015'}),[['class','Example',42,true],42])
  assert.throws(()=>execute('@(() => 3) class C{}',{...modern,target:'es2015'}),TypeError)
})

test('standard member decorators preserve key evaluation, context access and initializer phases',()=>{
  const source=`
    const events=[],key=Symbol();
    function log(v){events.push(v);return v}
    function method(fn,ctx){
      events.push(ctx.kind,ctx.static,ctx.private,ctx.name===key);
      ctx.addInitializer(function(){events.push(ctx.access.has(this),typeof ctx.access.get(this))});
      return function(n){return fn.call(this,n)+1}
    }
    function field(tag) {
      events.push(tag);
      return function(_,ctx){
        events.push(ctx.kind,ctx.name);
        ctx.addInitializer(function(){events.push("after"+ctx.access.get(this))});
        return function(value){events.push(tag+value);return value+1}
      }
    }
    class C {
      @field("a") @field("b") n=3;
      @method [(log("key"),key)](x:number){return this.n+x}
    }
    const c=new C();
    return [events,c[key](36)];
  `
  for(const target of ['es2015','es2022'])for(const minify of [false,true]){
    assert.deepEqual(execute(source,{...modern,target,minify}),[[
      'a','b','key','method',false,false,true,'field','n','field','n',true,'function','a3','b4','after5','after5'
    ],42])
  }
})

test('static decorators complete before static field values and class initializers run last',()=>{
  const source=`
    const events=[];
    function classDec(value,ctx){events.push("class");ctx.addInitializer(function(){events.push(this.x)})}
    function method(value,ctx){events.push("method");ctx.addInitializer(function(){events.push("init")});return ()=>42}
    @classDec class C{
      static x=(events.push('field'),this.get());
      @method static get(){return 0}
    }
    return events
  `
  assert.deepEqual(execute(source,{...modern,target:'es2015'}),['method','class','init','field',42])
})

test('standard decorators reject ambient fields and JavaScript parameter decorators',()=>{
  assert.throws(()=>compile('class C { @d declare x:any }',modern),/Decorators are not valid here/)
  assert.throws(()=>compile('class C { method(@d a){} }',{loader:'js'}),/not allowed in JavaScript/)
  assert.equal(compile('class C { #x = @d class {} }',modern),'class C {\n  #x = @d class {\n  };\n}\n')
})

test('standard decorated class expressions preserve names and enclosing scope',()=>{
  const src=`
    const events=[];
    const decorate=(C,ctx)=>{events.push(C.name,ctx.name);return class extends C{get(){return 42}}};
    const Box=@decorate class {};
    const Other=@decorate class Named {};
    return [events,new Box().get(),new Other().get()]
  `
  assert.deepEqual(execute(src,{...modern,target:'es2015'}),[['Box','Box','Named','Named'],42,42])
})

test('standard accessors and getters accept a replacement and validate decorator results',()=>{
  const src=`
    function plus({get,set},ctx){
      return {init(n){return n+1},get(){return get.call(this)+1},set(n){set.call(this,n+1)}}
    }
    function twice(old){return function(){return 2*old.call(this)}}
    class Item{
      @plus accessor n:number=1;
      @twice get x(){return this.n}
    }
    const i=new Item(),before=i.x;
    i.n=19;
    return [before,i.x]
  `
  const opts={...modern,target:'es2015'}
  assert.deepEqual(execute(src,opts),[6,42])
  assert.throws(()=>execute('class Test{@(()=>false) method(){}}',opts),TypeError)
})

test('legacy decorators only permit await and yield in the enclosing evaluation context',()=>{
  assert.throws(()=>compile('function f(){@dec(await n) class C{}}'),/await/)
  assert.throws(()=>compile('function f(){class C{@dec(yield n) value}}'),/yield/)
  assert.throws(()=>compile('function* f(){class C{m(@dec(yield n) v){}}}'),/yield/)
  assert.doesNotThrow(()=>compile('async function f(){@dec(await n) class C{}}'))
  assert.doesNotThrow(()=>compile('function* f(){@dec(yield n) class C{}}'))
})

test('legacy decorators retain private-name scope without changing factory order',()=>{
  const src=`
    const log=[];
    function note(n){log.push(n);return ()=>{}}
    class C {
      static #value=41;
      @note('first') plain(){}
      @note(C.#value) method(@note(C.#value+1) n){}
      static { log.push("static") }
    }
    return log
  `
  for(const target of ['esnext','es2015'])assert.deepEqual(execute(src,{...legacy,target}),['static','first',41,42])
})

test('unrelated decorators in comments and strings have no effect',()=>{
  const source='/* @dec */ const s="@plain"; return s'
  assert.equal(execute(source),'@plain')
  assert.equal(execute(source,{target:'es2015'}),'@plain')
})

test('parameter decorators in async methods diagnose the reserved await keyword',()=>{
  const input='function outer(){class C {async f(@use(await value) n){}}}'
  assert.throws(()=>compile(input),/keyword "await" cannot be used here/)
})

test('helper identifiers are isolated from user bindings and private names',()=>{
  const src=`
    const __rbD0_apply=()=>{throw 1},__rbD1_values1=3;
    function d(fn){return function(){return fn.call(this)+1}}
    class C{#__rbD2_init=41;@d m(){return this.#__rbD2_init}}
    return new C().m()
  `
  assert.equal(execute(src,{...modern,target:'es2015'}),42)
})
