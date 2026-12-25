import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printParsed,transformSync} from '../index.mjs'

const lower=(source,minify=false)=>transformSync(source,{loader:'ts',target:'es2017',minify}).code
function run(source,expected) {
  for(const minify of [false,true]) {
    const code=lower(source,minify)
    assert.doesNotMatch(code,/\.\.\./)
    assert.deepEqual(Function(code)(),expected)
  }
}

test('object spread helpers share declarations and preserve the source order of JSX arguments',async()=>{
  const source='const x={a,...b,c,...d};const view=<Box {...b} enabled/>'
  const {code}=await printParsed(source,{loader:'tsx',target:'es2017'})
  assert.equal(code,'const x = __spreadValues(__spreadProps(__spreadValues({ a }, b), { c }), d);\nconst view = /* @__PURE__ */ React.createElement(Box, __spreadProps(__spreadValues({}, b), { enabled: true }));\n')
  const text=lower('const a={...b,c};const d={...e,f}')
  assert.equal(text.match(/Reflect\.ownKeys\(/g)?.length,2)
})

test('a literal prototype setter after a spread changes the prototype without touching own data',()=>{
  run(`
    const p={x:7,set z(v){throw v}},s={["__proto__"]:2,z:1}
    const obj={...s,__proto__:p,...{z:42}}
    const blank={...s,"__proto__":null,k:3}
    const other={...s,__proto__:0}
    return [Object.getPrototypeOf(obj)===p,obj.__proto__,obj.x,obj.z,
      Object.getPrototypeOf(blank),blank.__proto__,blank.k,Object.getPrototypeOf(other)===Object.prototype]
  `,[true,2,7,42,null,2,3,true])
  run(String.raw`const p={x:4};const obj={...{},"__pr\u006fto__":p};return [obj.x,Object.hasOwn(obj,"__proto__")]`,[4,false])
  assert.throws(()=>lower('const obj={__proto__:null,...x,__proto__:y}'),SyntaxError)
})

test('a data definition breaks a getter/setter pair even when the keys are computed',()=>{
  run(`
    const trace=[],key=()=>{trace.push("key");return "x"}
    const a={set x(v){throw v},...{},[key()]:0,get [key()](){trace.push("get");return 5}}
    const b={get x(){return 7},...{},set x(v){trace.push(v)}}
    const c={get x(){return 9},...{},[key()]:0,set [key()](v){trace.push(v)}}
    const ad=Object.getOwnPropertyDescriptor(a,"x")
    b.x=3;c.x=6
    return [ad.set,a.x,b.x,c.x,trace]
  `,[undefined,5,7,undefined,['key','key','key','key',3,6,'get']])
})

test('spread keeps one key snapshot per source and stops at the first abrupt completion',()=>{
  run(`
    let log=[],sym=Symbol()
    const s=new Proxy({get x(){log.push("x");delete this.y;return 7},y:3,[sym]:4},
      {ownKeys(o){log.push("keys");return Reflect.ownKeys(o)}})
    const obj={...(log.push("left"),s),k:log.push("definition"),...(log.push("right"),null)}
    try {const fail={...{get a(){throw 9}},b:log.push("bad")}}catch(e){log.push(e)}
    return [obj.x,obj.y,obj[sym],obj.k,log]
  `,[7,undefined,4,4,['left','keys','x','definition','right',9]])
})

test('generated spread helpers avoid capturing local names and keep strict directives',()=>{
  run(`
    "use strict";
    const __spreadValues=2,__spreadProps=3
    function f(__spreadValues2,__spreadProps2){
      const item={...{x:__spreadValues},y:__spreadProps,...{z:__spreadValues2},k:__spreadProps2}
      return [item,this]
    }
    return f(5,7)
  `,[{x:2,y:3,z:5,k:7},undefined])
})

test('typed parameters avoid free names, preserve public keys and skip occupied aliases',()=>{
  const source='function pick({x,...other}){return {x,other}};const x2=4;return [pick({x:1,y:2}),x,x2]'
  const code=transformSync(source,{loader:'ts'}).code
  assert.match(code,/function pick\(\{ x: x3, \.\.\.other \}\)/)
  assert.match(code,/return \{ x: x3, other \}/)
  assert.deepEqual(Function('x',code)(8),[{x:1,other:{y:2}},8,4])
  const typed='const read=({...value}: Record<string,number>)=>value; class C { read(value){return value} }; return [read({a:1}),new C().read(4),value]'
  const js=transformSync(typed,{loader:'ts',target:'es2018'}).code
  assert.match(js,/\.\.\.value2/)
  assert.match(js,/read\(value2\)/)
  assert.deepEqual(Function('value',js)(9),[{a:1},4,9])
})

test('parameter names stay observable under direct eval, inferred function names and body redeclarations',()=>{
  for(const [source,expected] of [
    ['function f(x){return eval("x")}return [f(3),x]',[3,4]],
    ['function f(x=()=>0){return x.name}return [f(),x]',['x',4]],
    ['function f(x){x=()=>0;return x.name}return [f(),x]',['x',4]],
    ['function f(x){var x;return x}return [f(3),x]',[3,4]],
  ]){
    const js=transformSync(source,{loader:'ts'}).code
    assert.deepEqual(Function('x',js)(4),expected)
  }
})

function linked(files) {
  return buildSync({entryPoints:['entry.ts'],files,bundle:true,write:false,format:'esm',
    tsconfigRaw:{compilerOptions:{useDefineForClassFields:false}}}).outputFiles[0].text
}
test('a shared TS scope separates global reads, class self references and namespace parameters',()=>{
  const code=linked({
    'entry.ts':'import ext from "./extern";import C from "./class";import a from "./a";import b from "./b";send(ext,C.name,C.x instanceof C,a.v,b.v)',
    'extern.ts':'declare class Unit{};export default Unit',
    'class.ts':'class Unit {static x=new Unit}interface Unit{};export default Unit',
    'a.ts':'namespace Unit {export let v=3}export default Unit',
    'b.ts':'namespace Unit {export type T=number}namespace Unit {export let v=4}export default Unit',
  })
  let result
  Function('send','Unit',code)((...values)=>{result=values},9)
  assert.deepEqual(result,[9,'Unit',true,3,4])
  assert.match(code,/\b(?:var|let) Unit2 = class Unit \{/)
  assert.match(code,/var Unit3;/)
  assert.match(code,/var Unit4;/)
  assert.doesNotMatch(code,/\.exports\b/)
})

test('a namespace parameter cannot capture a nested declaration, a free name or shorthand keys',()=>{
  const code=linked({
    'entry.ts':'import ext from "./extern";import a from "./a";import b from "./b";send(ext,a.v,b.read(9),Unit2)',
    'extern.ts':'declare let Unit:number;export default Unit',
    'a.ts':'namespace Unit {export let v=4}export default Unit',
    'b.ts':'namespace Unit {export function read(Unit2:number){return {Unit2}}}export default Unit',
  })
  let result
  Function('send','Unit','Unit2',code)((...values)=>{result=values},7,8)
  assert.deepEqual(result,[7,4,{Unit2:9},8])
})

test('hoisted functions can use object spread before ordinary module statements run',()=>{
  const code=lower('function copy(source){return {...source, after:2}}')
  // Call the declaration immediately after instantiation, as a cyclic
  // importer can do before the exporting module starts evaluation.
  assert.deepEqual(Function('return copy({first:1});\n'+code)(),{first:1,after:2})
})

test('rest declarations, parameters and assignments share one collision-free copy helper',()=>{
  const code=lower(`
    const __objRest=8,__spreadValues=9
    const {...first}={a:1}
    let tail
    function read({a,...params}){return params}
    const source={a:2,b:3}
    const value=({...tail}=source)
    return [__objRest,__spreadValues,first,tail,read(source),value===source,{...read(source),c:4}]
  `)
  assert.deepEqual(Function(code)(),[8,9,{a:1},{a:2,b:3},{b:3},true,{b:3,c:4}])
  assert.equal(code.match(/Reflect\.ownKeys\(/g)?.length,2)
  run('const {...x}=null;return x',{})
  run('const trace=[];({...trace[trace.push(0)]}=void 0);return trace',[0,{}])
  run('try{const {k,...x}=null}catch(e){return e instanceof TypeError}',true)
  run('const trace=[];let k;try{({k,...trace[trace.push(0)]}=void 0)}catch(e){trace.push(e instanceof TypeError)}return trace',[true])
})
