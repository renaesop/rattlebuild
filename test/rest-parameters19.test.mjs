import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printParsed,transformSync} from '../index.mjs'
const target='es2015'
const run=(source,expected)=>{
  for(const minify of [true,false]){
    const {code}=transformSync(source,{target,minify})
    assert.doesNotMatch(code,/\.\.\.\s*(rest|tail)\b/)
    assert.deepEqual(Function(code)(),expected)
  }
}

test('constructor destructuring runs before super, fields immediately afterward',async()=>{
  const input='class Foo extends Bar {bar(){} foo;constructor({...args}){super()}}'
  assert.equal((await printParsed(input,{target})).code,
    'class Foo extends Bar {\n  constructor(_a) {\n    var args = __objRest(_a, []);\n    super();\n    __publicField(this, "foo");\n  }\n  bar() {\n  }\n}\n')
  run('let log=[];class B{constructor(r){log.push(r.x)}}class C extends B{a=41;constructor({...rest}){super(rest);log.push(this.a)}}new C({get x(){log.push(1);return 42}});return log',[1,42,41])
})
test('rest parameters read excluded keys once and copy enumerable own strings and symbols',()=>{
  run(`let events=[],sym=Symbol();let item=Object.create({z:1});
    Object.defineProperties(item,{a:{enumerable:true,get(){events.push(1);return 40}},b:{enumerable:true,get(){events.push(2);return 1}},hidden:{value:17}})
    item[sym]=1;item['__proto__']=null;
    function f({a:x,...rest}){return [events,x+rest.b+rest[sym],'a' in rest,'z' in rest,'hidden' in rest]}
    return f(item)`,[[1,2],42,false,false,false])
  run('function f({...rest}){return [rest[0],rest[1],Object.hasOwn(rest,"__proto__"),Object.getPrototypeOf(rest)===Object.prototype]}return [f("ab"),f({["__proto__"]:42})]',
    [['a','b',false,true],[undefined,undefined,true,true]])
})
test('several parameters, arrows, methods, shadowed helper names and early failures',()=>{
  run(`const __objRest=2,_a=1;const f=({x,...rest},{y,...tail})=>[x+rest.b+y+tail.a,__objRest,_a];
    const obj={f({a,...rest}){return [a,rest.x]}}
    return [f({x:30,b:5},{y:4,a:3}),obj.f({a:1,x:2}),f.length]`,[[42,2,1],[1,2],2])
  run('function f({...rest}){return rest}return [f(null),f(undefined)]',[{},{}])
  run('let entered=0;function f({key,...rest}){entered++}for(const x of [null,undefined]){try{f(x)}catch(e){if(!(e instanceof TypeError))throw e}}return entered',0)
  run('function f(x,{...rest}){x=3;return [x,arguments[0],rest.x]}return f(1,{x:2})',[3,1,2])
  assert.throws(()=>transformSync('function f({...rest,a}){}',{target}),/rest/i)
})

test('a body-level function shadows a binding after destructuring has run',()=>{
  run(`let n=0;function pick({x,...rest}){
        function rest(){return 1}
        function x(){return 40}
        return x()+rest()+n
      }
      return pick({x:3,get y(){n++;return 2}})`,42)
  run('function g({...rest}){{function another(){}}return rest.a}return g({a:42})',42)
})

test('async forms finish rest binding in the call and deliver throws as rejections',async()=>{
  const src='return async ({x,...rest})=>x+rest.y'
  for(const target of ['es2015','es2017']){
    const fn=Function(transformSync(src,{target}).code)()
    assert.equal(await fn({x:41,y:1}),42)
    await assert.rejects(fn(null),TypeError)
    const error=new Error('getter')
    await assert.rejects(fn({get y(){throw error}}),e=>e===error)
  }
})

test('a default closure captures a later rest binding and generator parameters still reject',()=>{
  run('function f(x=()=>rest,{...rest}){return x()}return f(undefined,{n:42})',{n:42})
  assert.throws(()=>transformSync('function* f({...rest}){yield rest}',{target}),/object rest/)
})
