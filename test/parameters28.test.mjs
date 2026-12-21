import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

const lower=(src, options={})=>transformSync(src,{target:'es2019',...options}).code
function check(src, expected) {
  for (const minify of [false,true]) {
    const code=lower(src,{minify})
    assert.doesNotMatch(code,/\?\.|\?\?=|&&=|\|\|=/)
    assert.deepEqual(Function(code)(),expected,code)
  }
}

test('computed assignments in parameter initializers do not read a shadowed or uninitialized Reflect',()=>{
  check(`
    const events=[], symbol=Symbol(), obj={}
    const key={ [Symbol.toPrimitive](hint){events.push(hint);return symbol} }
    function put(o,k,x=o[k] ??= (events.push("rhs"),7),Reflect){return x}
    function read(o,k,x=o[k] &&= 8){var Reflect;return x}
    return [put(obj,key),put(obj,key),read(obj,key),obj[symbol],events]
  `,[7,7,8,8,['string','rhs','string','string']])
  check(`
    const obj={["__proto__"]:0,"":0}
    const f=(Reflect,Object,k,v=obj[k] ||= 3)=>v
    return [f(null,null,"__proto__"), f(null,null,""), obj.__proto__, obj[""]]
  `,[3,3,3,3])
})

test('abrupt receiver, key and operand evaluation in defaults remains ordered and short-circuited',()=>{
  check(`
    let log=""
    function write(base, key, x=base[(log+="k",key)] ||= (log+="v",4), Reflect){return x}
    const key={toString(){log+="t"; throw "stop"}}
    try {write(null,key)} catch(e) {log+=e.name}
    try {write({},key)} catch(e) {log+=e}
    return [write({x:1},"x"),log]
  `,[1,'kTypeErrorktstopk'])
})

test('literal computed keys and dotted assignments need no conversion helper or body temporary',()=>{
  const code=lower('function write(o,x=o["a-b"] ??= 7,y=o.z ||= 3){return [x,y]}')
  assert.doesNotMatch(code,/ownKeys|defineProperty|\bvar\b/)
  check(`
    const log=[]
    let outer={get x(){log.push("get");outer={};return null},set x(n){log.push(n)}}
    function f(a=outer["x"] ??= 2, b=outer.z ||= 7){var _a, _b;return [a,b]}
    return [f(),outer.x,outer.z,log,f.length]
  `,[[2,7],undefined,7,['get',2],0])
})

test('optional method defaults retain this, arguments and new.target without exposing the body scope',()=>{
  check(`
    const events=[]
    function method(a, b, c) {events.push(this.n,a,b,c);return this.n}
    method.call=method.apply=null
    let source={n:4,get m(){events.push("get");source=null;return method}}
    function C(n,x=source?.[(events.push("key"),"m")]?.(arguments[0],this instanceof C,new.target===C)){
      var source,Reflect
      this.x=x
    }
    return [new C(6).x,new C(7).x,events,C.length]
  `,[4,undefined,['key','get',4,6,true,true],1])
  check(`
    let count=0
    function f(o,x=o.inner.m?.(++count),Reflect){return x}
    const obj={inner:{v:5,m(n){return this.v+n}}}
    return [f(obj),f({inner:{}}),count]
  `,[6,undefined,1])
})

test('returning a function or an arrow with a block terminates the outer return statement',()=>{
  assert.equal(lower('function f(){return function(){return arguments[0]}}'),
    'function f() {\n  return function() {\n    return arguments[0];\n  };\n}\n')
  assert.equal(lower('function f(){return x=>{return x}}'),
    'function f() {\n  return (x) => {\n    return x;\n  };\n}\n')
})

test('one lexical capture holds the receiver and method through a reentrant default',()=>{
  const code=lower('function f(o,x=o?.m?.(1)){return x}')
  assert.equal(code.match(/=>/g)?.length,1)
  check(`
    const log=[]
    function read(o,x=o?.[(log.push("key"),"m")]?.((log.push("arg"),2))?.value){return x}
    const inner={m(n){return {value:n}}}
    const outer={v:40,get m(){
      log.push(read(inner))
      return function(n){return {value:this.v+n}}
    }}
    return [read(null),read({}),read(outer),log]
  `,[undefined,undefined,42,['key','key','key','arg',2,'arg']])
  check(`
    let n=0
    function f(o,v=(o?.m)(++n)){return v}
    try{f(null)}catch(e){return [e.name,n]}
  `,['TypeError',1])
})

test('generator defaults run when called and keep invalid assignment targets and direct eval guarded',()=>{
  check(`
    let log=""
    function* values(o,k,x=o[k] ??= (log+="x",5),y=o?.m?.(x),Reflect){
      log+="body"
      yield y
    }
    const iterator=values({m(v){log+="m";return v+1}},"n")
    return [log,iterator.next().value,log]
  `,['xm',6,'xmbody'])
  assert.throws(()=>lower('function f(o,x=o?.x ||= 1){}'),/Invalid assignment target/)
  assert.throws(()=>lower('function f(o,x=o?.m?.(eval("x"))){}'),/direct eval/)
})
