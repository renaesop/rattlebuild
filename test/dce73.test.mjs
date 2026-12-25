import {runInNewContext} from 'node:vm'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle} from '../index.mjs'

const settings=(source,options={})=>({
  files:{'main.js':source},entryPoints:['main.js'],write:false,bundle:false,keepNames:true,...options
})
const emit=(src,opts={})=>buildSync(settings(src,opts)).outputFiles[0].text
const printed=(src,opts={})=>printBundle(settings(src,opts)).outputFiles[0].text
const evaluate=(source,opts={})=>{
  const events=[]
  Function('capture',emit(source,opts))((...args)=>events.push(args))
  return events
}
const esm=code=>import('data:text/javascript,'+encodeURIComponent(code))

test('keepNames instruments declarations, leaves methods intact, and runs before static initializers',()=>{
  const src=`function work(){}
    class Widget {
      static seen=this.name
      static make(){return new this()}
      handler = function(){}
      #private = function(){}
      read(){return this.#private.name}
    }
    const value = Widget.make()
    capture(work.name,Widget.seen,value.handler.name,value.read(),Widget.make.name)
  `
  const code=printed(src)
  assert.match(code,/__name\(work, "work"\);/)
  assert.match(code,/static \{\s+__name\(this, "Widget"\);\s+\}\s+static seen/)
  assert.match(code,/__name\(function\(\) \{\s+\}, "#private"\)/)
  assert.doesNotMatch(code,/__name\(make|__name\(read/)
  assert.deepEqual(evaluate(src),[['work','Widget','handler','#private','make']])
})

test('class naming leaves static overrides, computed keys and self references alone',()=>{
  const src=`
    class WithField{static name="own"}
    class WithMethod{static name(){return 42}}
    class WithGetter{static get name(){return 7}}
    let count=0
    class Computed{static [(++count,"name")]=5}
    let thing=class thing{static saved=thing;static label=this.name}
    capture(WithField.name,WithMethod.name(),WithGetter.name,Computed.name,count,thing===thing.saved,thing.label)`
  const code=printed(src)
  assert.doesNotMatch(code,/__name\(this, "(WithField|WithMethod|WithGetter|Computed)"\)/)
  assert.deepEqual(evaluate(src),[['own',42,7,5,1,true,'thing']])
})

test('anonymous functions retain inferred names through defaults, assignments, and shorthand patterns',()=>{
  const src=`
    let callback
    callback ||= function(){}
    const descriptor={"a b":function(){},method(){}}
    const [item = function(){}] = []
    const {next = function(){}} = {}
    const target={}
    target.property=function(){}
    capture(callback.name,descriptor["a b"].name,descriptor.method.name,item.name,next.name,target.property.name)
  `
  const code=printed(src)
  assert.match(code,/__name\(function\(\) \{\s+\}, "callback"\)/)
  assert.match(code,/__name\(function\(\) \{\s+\}, "a b"\)/)
  assert.doesNotMatch(code,/__name\(function\(\) \{\s+\}, "property"\)/)
  assert.deepEqual(evaluate(src),[['callback','a b','method','item','next','']])
})

test('tree shaking removes unused names but preserves expression names and descriptors',()=>{
  const source=`
    function unused(){}
    function call(){}
    let fn=function original(){}
    class Constructor{}
    let C=class Internal{}
    capture(call.name,fn.name,Constructor.name,C.name,Object.getOwnPropertyDescriptor(fn,"name").configurable)
  `
  const options={bundle:true,format:'esm',minifySyntax:true}
  const code=printed(source,options)
  assert.doesNotMatch(code,/unused/)
  assert.match(code,/__name\(call, "call"\)/)
  assert.match(code,/__name\(this, "Internal"\)/)
  assert.deepEqual(evaluate(source,options),[['call','original','Constructor','Internal',true]])
})

test('eliminating an empty nested call preserves effect order and debugger boundaries',()=>{
  const source=`(()=>{function first(){}capture(first())})();
    (()=>{function second(){}debugger;capture(second())})();`
  const options={minifySyntax:true}
  const code=printed(source,options)
  assert.match(code,/__name\(first, "first"\), capture\(void 0\);/)
  assert.match(code,/__name\(second, "second"\);\s+debugger;\s+capture\(void 0\);/)
  assert.deepEqual(evaluate(source,options),[[undefined],[undefined]])
  assert.deepEqual(evaluate('(()=>{function f(){}f=()=>3;capture(f())})();',options),[[3]])
  assert.deepEqual(evaluate('(()=>{function f(){}capture(f(capture(2)))})();',options),[[2],[undefined]])
})

test('a lowered block declaration and an exported declaration retain their names',async()=>{
  const source='export function outer(){ {function inner(){return inner.name} const result=inner();return result} } outer()'
  const options={minifySyntax:true}
  const code=printed(source,options)
  assert.match(code,/__name\(outer, "outer"\), outer\(\);/)
  const mod=await esm(emit(source,options))
  assert.equal(mod.outer.name,'outer')
  assert.equal(mod.outer(),'inner')
})

test('helper names, frozen functions, lexical self references and user-defined names stay observable',()=>{
  const source=`
    const __name=5
    Object.freeze(early)
    function early(){}
    const f=function recursive(n){return n===0?recursive:recursive(n-1)}
    const key=Symbol("k")
    const obj={[key]:function(){}}
    capture(__name,early.name,f.name,f===f(2),obj[key].name)
  `
  assert.deepEqual(evaluate(source,{minifySyntax:true}),[[5,'early','recursive',true,'[k]']])
  assert.throws(()=>evaluate('capture(typeof later);const later=2',{bundle:true,format:'esm'}),ReferenceError)
})

test('naming never redefines an earlier replacement or a prototype setter value',()=>{
  const source=`
    early=7
    function early(){}
    const a={__proto__:function(){}}
    const b={"__proto__":function(){}}
    const c={["__proto__"]:function(){}}
    capture(early,Object.getPrototypeOf(a).name,Object.getPrototypeOf(b).name,c.__proto__.name)
  `
  assert.deepEqual(evaluate(source),[[7,'','','__proto__']])
})

test('computed class keys and preceding static initializers observe the original inferred name',()=>{
  const source=`
    const key="field"
    let first=class first { static initial=this.name; static name="after" }
    let second=class second { static [key]=1 }
    capture(first.initial,first.name,second.name,second.field)`
  assert.deepEqual(evaluate(source),[['first','after','second',1]])
})

test('parameter collisions preserve shorthand keys and only reuse a local name in independent scopes',()=>{
  const src=`
    function task(){}
    function one(task=function(){}){}
    function two([task=function(){}]){}
    function three({task=function(){}}){}
    function four({task=function(){}}){return task.name}
    capture(four({}),four({task:function app(){}}),task.name)`
  const code=printed(src)
  assert.match(code,/function one\(task2 = function\(/)
  assert.match(code,/function two\(\[task2 = .*__name\(/)
  assert.match(code,/function three\(\{ task: task2 = .*__name\(/)
  assert.deepEqual(evaluate(src),[['task','app','task']])
})

test('bundled typeof reads are discarded only when their result is unused',()=>{
  const opts={keepNames:false,bundle:true,format:'esm'}
  const code=emit('typeof hoisted;typeof plain;typeof gen;typeof asyncFn;var hoisted;function plain(){}function* gen(){}async function asyncFn(){}capture(1)',opts)
  assert.doesNotMatch(code,/hoisted|plain|gen|asyncFn/)
  const values=[]
  Function('capture',code)(value=>values.push(value))
  assert.deepEqual(values,[1])
  for(const declaration of ['let value','const value=1','class value{}']) {
    assert.doesNotMatch(emit('typeof value;'+declaration,opts),/typeof/)
    assert.throws(()=>evaluate('capture(typeof value);'+declaration,opts),ReferenceError)
  }
  const calls=[]
  const scope={get watched(){calls.push('read');return 4}}
  runInNewContext(emit('typeof watched',opts),scope)
  assert.deepEqual(calls,[])
  runInNewContext(emit('capture(typeof watched)',opts),{__proto__:scope,capture(){}})
  assert.deepEqual(calls,['read'])
})

test('dead control flow is discarded while reachable hoisted declarations remain available',()=>{
  const opts={keepNames:false,minifySyntax:true,bundle:true,format:'esm'}
  const src=`
    function read(){
      if(true) return [local,work()]
      if(unused()) return unused()
      if(flag){var local}
      function work(){return 8}
      throw unused()
    }
    capture(read())
  `
  const code=emit(src,opts)
  assert.doesNotMatch(code,/unused/)
  assert.deepEqual(evaluate(src,opts),[[[undefined,8]]])
  const after=`function f(){return ()=>later;const later=4}capture(f()())`
  assert.throws(()=>evaluate(after,opts),ReferenceError)
  assert.deepEqual(evaluate('function f(){try{return 2}finally{capture("finally")}}capture(f())',opts),[['finally'],[2]])
  assert.deepEqual(evaluate('function f(n){switch(n){case 1:return 7;case 2:return 8}}capture(f(1),f(2))',opts),[[7,8]])
})

test('a jump can bypass an Annex B outer assignment without skipping inner initialization',()=>{
  const opts={bundle:true,format:'esm',minifySyntax:true,keepNames:false}
  const source=`
    function local(){
      while(true) {
        if(true){capture(run());break}
        if(noop()){var uninitialized}
        function run(){return 7}
        throw never()
      }
    }
    function visible(){
      function read(){return other}
      while(true) {
        capture(other())
        break
        function other(){return 8}
      }
      capture(read())
    }
    local();visible()
  `
  const code=emit(source,opts)
  assert.doesNotMatch(code,/never/)
  assert.match(code,/let run2 = function\(/)
  assert.deepEqual(evaluate(source,opts),[[7],[8],[undefined]])
})

test('a preceding call can redefine a hoisted function through a later declaration',()=>{
  const opts={minifySyntax:true}
  const frozen='before(); function fn(){} function before(){fn=Object.freeze(function other(){})} capture(fn.name)'
  assert.deepEqual(evaluate(frozen,opts),[['other']])
  const accessor=`
    before(); function fn(){}
    function before(){Object.defineProperty(fn,"name",{get(){capture("getter");return "custom"}})}
    capture(fn.name)
  `
  assert.deepEqual(evaluate(accessor,opts),[['getter'],['custom']])
})
