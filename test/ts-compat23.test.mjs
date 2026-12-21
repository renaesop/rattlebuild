import test from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'

const legacy={loader:'ts',tsconfigRaw:{compilerOptions:{experimentalDecorators:true}}}
const compile=(source,options={})=>transformSync(source,{...legacy,...options}).code
const run=(source,options)=>Function(compile(source,options))()

test('parser output references unlinked helpers, while normal transforms link the runtime',async()=>{
  const source='@outside @factory(2) class Model { @method save(@param name:string){} }'
  const {code}=await printParsed(source,legacy)
  assert.equal(code,`let Model = class {
  save(name) {
  }
};
__decorateClass([
  method,
  __decorateParam(0, param)
], Model.prototype, "save", 1);
Model = __decorateClass([
  outside,
  factory(2)
], Model);
`)
  const js=compile(source)
  assert.match(js,/function __decorateClass\(/)
  assert.match(js,/function __decorateParam\(/)
  const log=[]
  const value=Function('outside','factory','method','param',js+'return [Model.ready,Model.count]')(
    C=>{C.ready=true},n=>C=>{C.count=n},(_target,key)=>{log.push(key)},(_target,_key,i)=>{log.push(i)})
  assert.deepEqual(log,[0,'save'])
  assert.deepEqual(value,[true,2])
})

test('legacy class decorators replace the binding captured by methods and fields',()=>{
  const source=`
    let original
    function wrap(C){original=C;return class extends C { static wrapped = true }}
    @wrap class Model<T> {
      field=Model
      self(){return Model}
      static current(){return Model}
      read(Model){return Model}
    }
    const m=new Model()
    return [original!==Model,m.field===Model,m.self()===Model,original.current()===Model,m.read(4),original.name]
  `
  for(const target of ['esnext','es2015']) for(const minify of [false,true]) {
    assert.deepEqual(run(source,{target,minify}),[true,true,true,true,4,'Model'])
  }
})

test('static class initialization sees the original while deferred reads see the replacement',()=>{
  const source=`
    function tag(old){return {old}}
    @tag class Box {
      static snapshot=Box
      static read=()=>Box
      static {this.old=Box}
    }
    return [Box.old===Box.old.snapshot,Box.old===Box.old.old,Box.old.read()===Box]
  `
  for (const target of ['esnext','es2015']) assert.deepEqual(run(source,{target}),[true,true,true])
  assert.throws(()=>run('function d(){} @d class C extends C {}'),ReferenceError)
  assert.throws(()=>run('function d(){} @d class C { [C](){} }'),ReferenceError)
})

test('legacy expression grouping preserves comma side effects, shadowing and helper collisions',()=>{
  const src=`
    const log=[], __decorateClass=1, __decorateClass2=2, __decorateParam=3
    function dec(C){log.push(C.name)}
    function param(_,key,index){log.push(key,index)}
    @(log.push('first'),dec) class Item {
      save(@param v:number){}
    }
    return [log,__decorateClass,__decorateClass2,__decorateParam]
  `
  assert.deepEqual(run(src),[['save',0,'first','Item'],1,2,3])
  assert.throws(()=>compile('@dec function test(){}'),/Decorators are not valid here/)
})

test('named and anonymous default declarations export the decorated value',async()=>{
  for(const name of ['Named','']) {
    const input='function add(Base){return class extends Base { value=42 }}; @add export default class '+name+' {}'
    const module=await import('data:text/javascript,'+encodeURIComponent(compile(input)))
    assert.equal(new module.default().value,42)
  }
})

test('earlier module-only angle errors precede fatal syntax errors',()=>{
  for(const [later,text,column] of [
    ['const = 2','Expected identifier but found "="',6],
    ['const x = ;','Unexpected ";"',10],
    ['const arr=[0;','Expected "]" but found ";"',12],
    ['const x = 2 bad','Expected ";" but found "bad"',12],
  ]) {
    assert.throws(()=>transformSync('let a=<T>value;\n'+later,{loader:'default',sourcefile:'example.cts'}),error=>{
      assert.deepEqual(error.errors?.map(({text,location})=>[text,location.line,location.column]),[
        ['This syntax is not allowed in files with the ".mts" or ".cts" extension',1,6],
        [text,2,column]
      ])
      return true
    })
  }
})

test('a decorated class evaluates its base only once and keeps its own name uninitialized during heritage evaluation',()=>{
  const source=`
    let applies=0, original;
    function base(){applies++;return class Parent {}}
    function wrap(C){original=C;return class extends C{}}
    @wrap class Child extends base(){
      static snapshot=Child
      static latest(){return Child}
      self(){return Child}
    }
    return [applies, Child.snapshot===original, Child.latest()===Child, new Child().self()===Child]
  `
  for(const target of ['esnext','es2015']) assert.deepEqual(run(source,{target}),[1,true,true,true])
  assert.throws(()=>run('function d(){} @d class Child extends Child { static v=Child }'),ReferenceError)
})
