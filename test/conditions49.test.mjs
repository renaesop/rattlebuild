
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,printParsed,buildSync} from '../index.mjs'

const compact=(source,extra={})=>transformSync(source,{minifySyntax:true,...extra}).code
const parse=async (source,extra={})=>(await printParsed(source,{minifySyntax:true,...extra})).code
const check=(source,expected)=>{
  for(const extra of [{},{minifyWhitespace:true},{minify:true}]){
    assert.deepEqual(Function(compact(source,extra))(),expected)
  }
}

test('unused null guards can become optional chains while their boolean values cannot',async()=>{
  for(const source of ['obj != null && obj.read(1)','null != obj && obj.read(1)',
      'obj == null || obj.read(1)','null == obj || obj.read(1)',
      'if(obj!=null)obj.read(1)','if(obj==null);else obj.read(1)']){
    assert.equal(await parse(source),'obj?.read(1);\n')
    assert.doesNotMatch(await parse(source,{target:'es2019'}),/\?\./)
  }
  assert.equal(compact('let obj; if(obj != null) obj.get(missing())'),'let obj;\nobj?.get(missing());\n')
  assert.equal(await parse('flag = a != null && a.b()'),'flag = a != null && a.b();\n')
  assert.equal(await parse('return a == null || a.b()'),'return a == null || a.b();\n')
  for(const source of ['a == null && a.b()','a != null || a.b()','a !== null && a.b()',
      'obj.a != null && obj.a.b()','a != null && b.a()','a != null && a.b() + c()']){
    assert.doesNotMatch(await parse(source),/\?\./)
  }
  check('let calls=[];let s="abc";s!=null&&calls.push(s.slice(1));let a;a!=null&&a.f(calls.push(1));return calls',['bc'])
  check('let out=[];function call(a){if(a!=null)a.m(out.push("arg"))}call(null);call({k:5,m(v){out.push(this.k,v)}});return out',['arg',5,1])
  check('let n=0;let o={get a(){return ++n===1?{}:{m(){return n}}}};return [o.a!=null && o.a.m(),n]',[2,2])
})

test('strict null checks keep property effects and respect shadowing, targets and dynamic lookup',async()=>{
  for(const [source,expected] of [
    ['return a===null||a===undefined','return a == null;\n'],
    ['return a===undefined||a===null','return a == null;\n'],
    ['return a!==undefined&&a!==null','return a != null;\n'],
    ['return a!==null&&a!==undefined','return a != null;\n']
  ])assert.equal(await parse(source),expected)
  assert.equal(compact('let x,y,z;return x!=null?x:y!=null?y:z'),'let x, y, z;\nreturn x ?? y ?? z;\n')
  assert.doesNotMatch(compact('let x,y,z;return x!=null?x:y!=null?y:z',{target:'es2019'}),/\?\?/)
  check('const a=0,b=1,c=2;return a!=null?a:b!=null?b:c',0)
  check('function test(undefined){return value=>value!==null&&value!==undefined}return [test(7)(7),test(7)(void 0)]',[false,true])
  check('let i=0;with({get a(){return ++i===1?1:void 0}}){return [a===null||a===undefined,i]}',[true,2])
  check('let count=0;const obj={get a(){return ++count===1?2:null}};return [obj.a!==undefined && obj.a!==null,count]',[false,2])
  assert.throws(Function(compact('return x===null||x===undefined; let x')),ReferenceError)
})

test('repeated identifiers in conditional arms preserve short circuiting and method receivers',async()=>{
  assert.equal(await parse('a ? a : b'),'a || b;\n')
  assert.equal(await parse('a ? b : a'),'a && b;\n')
  assert.equal(compact('let a=1;return a?a:missing()'),'let a = 1;\nreturn a || missing();\n')
  check('let a=0;return [a?missing():a,a?a:7]',[0,7])
  check('let n=0;const o={get a(){return ++n}};return [o.a?o.a:0,n]',[2,2])
  check('let a=0;return a?(a=1):a',0)
  check('let s=2;return s?s:fail()',2)
  check('let count=0;with({get a(){return ++count}}){return [a?a:0,count]}',[2,2])
})

test('pruning unused typeof and known globals does not erase TDZ, coercion or property calls',async()=>{
  assert.equal(await parse('typeof missing;Object;import.meta;typeof a == "number";'),'')
  assert.equal(await parse('typeof x != value + ""'),'value + "";\n')
  assert.equal(await parse('typeof x === "string";other()'),'other();\n')
  assert.equal(await parse('Object();notDefined;'),'Object(), notDefined;\n')
  const calls=[]
  assert.throws(()=>Function('Object',compact('Object();notDefined;'))(()=>calls.push(1)),ReferenceError)
  assert.deepEqual(calls,[1])
  assert.throws(Function(compact('typeof x; let x')),ReferenceError)
  assert.throws(Function(compact('Object; let Object')),ReferenceError)
  assert.throws(Function(compact('typeof (0, unavailable)')),ReferenceError)
  check('let n=0;typeof missing == {valueOf(){n++;return 1}};return n',1)
  check('let n=0;const obj={get value(){return ++n}};typeof obj.value;return n',1)
  check('let n=0;with({get x(){return ++n}}){typeof x}return n',1)
  const code=buildSync({entryPoints:['entry.js'],files:{'entry.js':'import.meta;export const n=1'},bundle:true,write:false,format:'esm',minifySyntax:true}).outputFiles[0].text
  assert.doesNotMatch(code,/import\.meta/)
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(code))).n,1)
})

test('a freshly created local object retains its receiver, argument order and thrown errors',()=>{
  for(const condition of ['if (o != null) {o.f(arg())}', 'o != null && o.f(arg())', 'o == null || o.f(arg())']){
    const source='const log=[];function arg(){log.push(1);return 2}const o={key:4,f(n){log.push(this.key,n)}};'+condition+';return log'
    for(const extra of [{},{minify:true}]){
      const code=compact(source,extra)
      assert.match(code,/\?\.f\(/)
      assert.deepEqual(Function(code)(),[1,4,2])
    }
    assert.doesNotMatch(compact(source,{supported:{'optional-chain':false}}),/\?\./)
  }
  const abrupt='const log=[];try{const o={get m(){log.push(3);throw 4}};if(o!=null)o.m(log.push(5))}catch(e){log.push(e)}return log'
  check(abrupt,[3,4])
  const unknown='const o=document.all;if(o!=null)o.m()'
  assert.doesNotMatch(compact(unknown),/\?\./)
  assert.doesNotMatch(compact('const o=lookup();return o===null||o===undefined'),/o == null/)
  assert.equal(compact('const o={};return o===null||o===undefined'),'const o = {};\nreturn o == null;\n')
})

test('host accessors are observable even when the returned value is unused',()=>{
  const code=compact('typeof readValue;return readValue?readValue:3')
  const values=[7,2,9]
  const saved=Object.getOwnPropertyDescriptor(globalThis,'readValue')
  Object.defineProperty(globalThis,'readValue',{configurable:true,get(){return values.shift()}})
  try{
    assert.equal(Function(code)(),9)
    assert.deepEqual(values,[])
  }finally{
    if(saved)Object.defineProperty(globalThis,'readValue',saved)
    else delete globalThis.readValue
  }
})
