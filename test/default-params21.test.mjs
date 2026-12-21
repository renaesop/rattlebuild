import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {transformSync} from '../index.mjs'

const lower=source=>transformSync(source,{target:'es2015'}).code
const run=source=>Function(lower(source))()

test('default and computed parameter expressions own their temporary bindings',()=>{
  assert.equal(lower('function pick(x=read() ?? backup()){}'),
    'function pick(x = ((_a) => (_a = read()) != null ? _a : backup())()) {\n}\n')
  assert.equal(lower('({[source()?.key]: item})=>item'),
    '({ [((_a) => (_a = source()) == null ? void 0 : _a.key)()]: item }) => item;\n')
  assert.equal(lower('({result=read() ?? 3})=>result'),
    '({ result = ((_a) => (_a = read()) != null ? _a : 3)() }) => result;\n')
  for(const prefix of ['m','*m']) {
    const source='const holder={'+prefix+'(n=read()?.value){return n}}'
    assert.doesNotMatch(lower(source),/\bvar\s+_/)
  }
})

test('formal expressions preserve lexical bindings, TDZ, anonymous names, and lazy order',()=>{
  assert.deepEqual(run(`
    let log='',_a=6
    function get(v){log+='r';return v}
    function key(){log+='k';return {x:'name'}}
    function f(v, {[key()?.x]: n=get(v) ?? (log+='b',_a)}={}, a=get(null) ?? arguments[0],b=get(null) ?? this.b){
      var _a=3,key=0,get=0
      return [n,a,b,log]
    }
    return [f.call({b:7},0),f.call({b:8},undefined)]
  `),[[0,0,7,'krrr'],[6,undefined,8,'krrrkrbrr']])
  assert.throws(()=>run('function f(a = read() ?? b, b=1){} function read(){} f()'),ReferenceError)
  assert.equal(run('function f(n=(()=>1)?.name){return n} return f()'),'')
})

test('evaluating a parameter must not read an accessor-backed global twice',()=>{
  for(const [expression,result] of [['value ?? 1',5],['value?.x',6],['yield ?? 1',7]]) {
    let count=0
    const scope={get value(){count++;return expression==='value ?? 1'?5:{x:6}},get yield(){count++;return 7}}
    const code=lower('function pick(x='+expression+'){return x} pick()')
    assert.equal(runInNewContext(code,scope),result)
    assert.equal(count,1)
  }
})

test('optional calls snapshot the receiver before a getter, and skip arguments when missing',()=>{
  const input=`
    let events='', obj
    function method(x){events+='m';return this.v+x}
    method.call=0
    method.apply=0
    obj={v:2, get method(){events+='g';obj=null;return method}}
    function arg(){events+='a';return 3}
    function pick(x=obj?.method?.(arg())){return x}
    return [pick(),pick(),events]
  `
  assert.deepEqual(run(input),[5,undefined,'gam'])
  assert.equal(run('function f(Reflect,o,n=o.m?.()){return n} return f(0,{v:9,m(){return this.v}})'),9)
  assert.throws(()=>lower('function f(x = read()?.method(eval("x"))){}'),/direct eval/)
})

test('computed keys retain receivers, nested arrows retain their own body, and generators evaluate defaults on invocation',()=>{
  assert.deepEqual(run(`
    let log=''
    const source={key:'n', get read(){log+='g';return function(){log+='c';return this.key}}}
    const holder={*pick({[source?.read?.()]:n}, next=()=>source?.key){yield [n,next()]}}
    const it=holder.pick({n:42})
    const before=log
    return [before,it.next().value,log]
  `),['gc',[42,'n'],'gc'])
  assert.deepEqual(run(`
    function Item(x,n=this.method?.(arguments[0]),name=new.target?.name){this.result=[n,name]}
    Item.prototype.method=function(x){return x}
    return new Item(9).result
  `),[9,'Item'])
  assert.equal(run('class A {f(){return this.v}} class B extends A {run(n=super.f?.()){return n}} const b=new B; b.v=6; return b.run()'),6)
})
