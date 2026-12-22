import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

function execute(source,expected){
  for(const target of ['es2015','es2017']) for(const minify of [false,true]){
    const {code}=transformSync(source,{target,loader:'ts',minify})
    assert.doesNotMatch(code,/\.\.\.\s*[a-zA-Z_$]/)
    assert.deepEqual(Function(code)(),expected)
  }
}

test('computed rest keys use the source before a key reassigns it',()=>{
  execute('var src={x:3,y:5}, {[(src={z:7},"x")]:value,...rest}=src;return [value,rest,src]',[3,{y:5},{z:7}])
})

test('computed rest keys coerce once, skip excluded getters and keep other symbols',()=>{
  execute(String.raw`
    const log=[], x=Symbol("x"), kept=Symbol("k")
    const k={ [Symbol.toPrimitive](hint){log.push(hint);return x} }
    const source={get [x](){log.push("get");return 7}, get y(){log.push("rest");return 9},[kept]:3}
    const {[k]:a, ...rest}=source
    return [a,rest.y,rest[kept],x in rest,log]
  `,[7,9,3,false,['string','get','rest']])
})

test('declaration order includes defaults, repeated computed keys and normalized literal keys',()=>{
  execute(String.raw`
    let log=[]
    const src={x:"second",second:8,0:5,16:6,"a-b":4,tag:"done"}
    const {["empty"]:first=(log.push(1),"x"), [first]:key, [[key][0]]:a, [key]:b,
      [-0]:zero, 0x10:hex, "a-b":dash, ...rest}=src
    return [log,a,b,zero,hex,dash,rest]
  `,[[1],8,8,5,6,4,{tag:'done'}])
})

test('abrupt completion before a computed key or during conversion stops the remaining operations',()=>{
  execute(String.raw`
    const log=[]
    try {const {[(log.push("bad"),"x")]:a,...rest}=null}
    catch(e){log.push(e instanceof TypeError)}
    const k={ [Symbol.toPrimitive](){throw 42} }
    try {let {[k]:x,[log.push("bad")]:y,...rest}={get z(){log.push("bad")}}}
    catch(e){log.push(e)}
    return log
  `,[true,42])
})

test('computed __proto__ and escaped identifiers exclude exactly the selected own keys',()=>{
  execute('let __rbRest1_keys=3; const {["__proto__"]:p,\\u0061:a,...r}={["__proto__"]:7,a:6,b:5}; return [p,a,r,__rbRest1_keys]',[7,6,{b:5},3])
})
