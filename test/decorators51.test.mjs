import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync, printParsed, build} from '../index.mjs'

const lower = {supported:{decorators:false}}
const execute = (text, opts=lower) => Function(transformSync(text, opts).code)()

for (const loader of ['js','ts']) {
  const opts = {...lower,loader}
  test(loader+' public member decorator lowering keeps the pre-link calling convention',async()=>{
    assert.equal((await printParsed('class Box { @wrap read() {return 3} }',opts)).code,
`var _read_dec, _init;
_read_dec = [wrap];
class Box {
  constructor() {
    __runInitializers(_init, 5, this);
  }
  read() {
    return 3;
  }
}
_init = __decoratorStart(null);
__decorateElement(_init, 1, "read", _read_dec, Box);
__decoratorMetadata(_init, Box);
`)
    assert.equal((await printParsed('class Box { @double static accessor size }',opts)).code,
`var _size_dec, _init, _size;
_size_dec = [double];
class Box {
}
_init = __decoratorStart(null);
_size = new WeakMap();
__decorateElement(_init, 12, "size", _size_dec, Box, _size);
__decoratorMetadata(_init, Box);
__privateAdd(Box, _size, __runInitializers(_init, 8, Box)), __runInitializers(_init, 11, Box);
`)
    assert.equal((await printParsed('@seal class Item {}',opts)).code,
`var _Item_decorators, _init;
_Item_decorators = [seal];
class Item {
}
_init = __decoratorStart(null);
Item = __decorateElement(_init, 0, "Item", _Item_decorators, Item);
__runInitializers(_init, 1, Item);
`)
  })
}

test('class expression decorators stay inline and compact lists need no gaps',async()=>{
  const src='class Test { @a\n@b @c\nx = @d\n@e\nclass {} }'
  assert.equal((await printParsed(src)).code,'class Test {\n  @a\n  @b @c\n  x = @d @e class {\n  };\n}\n')
  assert.equal((await printParsed(src,{minifyWhitespace:true})).code,'class Test{@a@b@c x=@d@e class{}}')
  assert.equal((await printParsed('class X { a=class {};\n[b]=3 }',{minifyWhitespace:true})).code,'class X{a=class{};[b]=3}')
})

const order = `
  const log=[];
  function mark(tag){
    log.push(tag);
    return function(value,ctx){
      log.push('apply '+tag);
      ctx.addInitializer(function(){log.push('after '+tag)});
      if(ctx.kind==='class')return class extends value {};
      if(ctx.kind==='field')return function(n){log.push('set '+tag);return n+2};
      if(ctx.kind==='accessor')return {init(n){log.push('set '+tag);return n*3}};
    };
  }
  @mark('class') class Box {
    @mark('a') @mark('b') field=2;
    @mark('s') static accessor count=5;
    @mark('x') accessor x=4;
    @mark('m') method(){}
    @mark('t') static test(){}
    @mark('u') static z=6;
  }
  const b=new Box();
  return [Box.count,Box.z,b.field,b.x,log];
`
const expected=[15,8,6,12,[
  'class','a','b','s','x','m','t','u',
  'apply s','apply t','apply x','apply m','apply u','apply b','apply a','apply class',
  'after t','set s','after s','set u','after u','after class',
  'after m','set a','set b','after b','after a','set x','after x'
]]

test('class replacements receive static fields and initializer queues follow decorator order',()=>{
  for(const target of ['es2015','es2022'])for(const minify of [false,true]){
    assert.deepEqual(execute(order,{target,minify}),expected)
  }
})

test('accessors preserve receiver checks, context shape and metadata sharing',()=>{
  const source=`
    const log=[];
    let metadata, read, add;
    function prop(value,ctx){
      read=value.get;
      metadata=ctx.metadata;
      add=ctx.addInitializer;
      ctx.addInitializer(function(){log.push(ctx.access.has(this),ctx.access.get(this))});
      return {get(){return value.get.call(this)+1},set(n){value.set.call(this,n*2)}}
    }
    function replace(value,ctx){
      log.push(ctx.metadata===metadata, 'access' in ctx, 'private' in ctx);
    }
    @replace class Model { @prop accessor n=8 }
    const m=new Model();
    m.n=20;
    try{read.call({})}catch(e){log.push(e instanceof TypeError)}
    try{add(()=>{})}catch(e){log.push(e instanceof TypeError)}
    return [m.n,log,Model[Symbol.metadata||Symbol.for('Symbol.metadata')]===metadata]
  `
  assert.deepEqual(execute(source),[41,[true,false,false,true,9,true,true],true])
  for(const bad of ['null','1','{get:false}','{set:0}','{init:1}'])
    assert.throws(()=>execute('class C { @(()=>('+bad+')) accessor x }'),TypeError)
  assert.throws(()=>execute('class C { @(()=>true) x }'),TypeError)
  assert.throws(()=>execute('class C { @((v,c)=>c.addInitializer(null)) f(){} }'),TypeError)
})

test('temporary names and initializer state are local to each class evaluation',()=>{
  const src=`
    const _init=1,_v=2,_v_dec=3,__publicField=4,__decorateElement=5,__runInitializers=6;
    const classes=[];
    for(let i=0;i<3;i++){
      function add(value,ctx){const init=n=>n+i;return ctx.kind==='accessor'?{init}:init}
      class A { @add v=10 }
      class B { @add accessor v=20 }
      classes.push(A,B)
    }
    return [classes.map(K=>new K().v),_init+_v+_v_dec+__publicField+__decorateElement+__runInitializers]
  `
  assert.deepEqual(execute(src),[[10,20,11,21,12,22],21])
})

test('getter and setter decorations preserve both halves and the correct access object',()=>{
  const src=`
    let n=5;
    const keys=[];
    function change(fn,c){
      keys.push(c.kind,typeof c.access.get,typeof c.access.set);
      if(c.kind==='getter')return function(){return fn.call(this)*2};
      return function(x){return fn.call(this,x+1)}
    }
    class Pair { @change get v(){return n} @change set v(x){n=x} }
    let p=new Pair();p.v=20;
    return [p.v,keys]
  `
  assert.deepEqual(execute(src),[42,['getter','function','undefined','setter','undefined','function']])
})

test('bundled decorators retain runtime helpers and mutable exports',async()=>{
  const files={'entry.ts':"import {Box} from './box';export const result=new Box().value",
    'box.ts':'function plus(){return (n:number)=>n+1} export class Box { @plus value:number=41 }'}
  for(const minify of [false,true]){
    const out=await build({files,entryPoints:['entry.ts'],bundle:true,write:false,format:'esm',minify,target:'es2020'})
    const mod=await import('data:text/javascript,'+encodeURIComponent(out.outputFiles[0].text))
    assert.equal(mod.result,42)
  }
})

const oldTS={loader:'ts',target:'es2015',tsconfigRaw:{compilerOptions:{experimentalDecorators:true}}}
test('pre-link async tasks expose an imported helper and forward only needed arguments',async()=>{
  assert.equal((await printParsed('async function load(a, b=fetchDefault()){ return b }',{target:'es2015'})).code,
`function load(_0) {
  return __async(this, arguments, function* (a, b = fetchDefault()) {
    return b;
  });
}
`)
  assert.equal((await printParsed('async (a,b=23)=>{ return a+b }',{target:'es2015'})).code,
`(a, b = 23) => __async(null, null, function* () {
  return a + b;
});
`)
  assert.equal((await printParsed('async function action(){ @tag(await value) class Box {} }',oldTS)).code,
`function action() {
  return __async(this, null, function* () {
    let Box = class {
    };
    Box = __decorateClass([
      tag(yield value)
    ], Box);
  });
}
`)
})

test('legacy decorator factories await once and a rejected value aborts class decoration',async()=>{
  const src=`
    const log=[];
    function tag(n){log.push(n);return ()=>{log.push(n+10)}}
    async function run(){
      class C { @tag(await arguments[0]) read(@tag(await arguments[1]) n:number){} }
      return log;
    }
    return {run,log}
  `
  const {run,log}=execute(src,oldTS)
  assert.deepEqual(await run(Promise.resolve(1),Promise.resolve(2)),[1,2,12,11])
  log.length=0
  await assert.rejects(run(Promise.reject(new Error('no value')),2),/no value/)
  assert.deepEqual(log,[])
  assert.throws(()=>new run(),TypeError)
})

test('async arrows only move non-throwing defaults and keep lexical captures',async()=>{
  const source=`
    const __async=3,_0=5;
    function outer(){
      const plus=async (a,b=4)=>{return a+b+__async+_0};
      const read=async (a,b=4)=>{return this.n+arguments[0]+a+b};
      const bad=async (n=fail())=>{return n};
      function fail(){throw new Error('default')}
      async function f(){return arguments.length}
      return [plus,read,bad,f]
    }
    return outer.call({n:10},20)
  `
  for(const minify of [false,true]){
    const [plus,read,bad,f]=execute(source,{target:'es2015',minify})
    assert.equal(plus.length,1)
    assert.equal(await plus(30),42)
    assert.equal(await read(8),42)
    await assert.rejects(bad(),/default/)
    assert.equal(await f(1,2,3),3)
  }
})

test('accessor storage cannot capture runtime helpers or the initializer queue',()=>{
  const src=`
    function keep(){}
    class Values {
      @keep accessor _decorateElement=10;
      @keep accessor _privateAdd=12;
      @keep accessor init=20;
    }
    const v=new Values();
    return v._decorateElement+v._privateAdd+v.init
  `
  assert.equal(execute(src),42)
})

test('class replacement remains a live binding in named default exports',async()=>{
  const source=`
    function extend(Base){return class extends Base {answer(){return 42}}}
    @extend export default class Report {}
    export function current(){return Report}
  `
  const mod=await import('data:text/javascript,'+encodeURIComponent(transformSync(source,{target:'es2015'}).code))
  assert.equal(mod.default,mod.current())
  assert.equal(new mod.default().answer(),42)
})
