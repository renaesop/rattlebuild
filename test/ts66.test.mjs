import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

test('TS keeps an empty named clause after a default import only when preserving both clauses and effects',()=>{
  const input='import f, {} from "a";import g, {type K} from "b";import h, {x,type V} from "c";'
  const compile=compilerOptions=>transformSync(input,{loader:'ts',tsconfigRaw:{compilerOptions}}).code
  const preserved='import f, {} from "a";\nimport g, {} from "b";\nimport h, { x } from "c";\n'
  assert.equal(compile({verbatimModuleSyntax:true}),preserved)
  assert.equal(compile({preserveValueImports:true,importsNotUsedAsValues:'preserve'}),preserved)
  assert.equal(compile({preserveValueImports:true}),'import f from "a";\nimport g from "b";\nimport h, { x } from "c";\n')
  assert.equal(compile({importsNotUsedAsValues:'preserve'}),'import "a";\nimport "b";\nimport "c";\n')
})

const options={loader:'ts',minifySyntax:true,treeShaking:true}
test('inlined TS enum member keys become class field names and data property names',()=>{
  const src='enum K {A="a a",B=4} class C {[K.A]=K.A;[K.B]=1;[9]=5} send({[K.A]:new C(),[K.B]:K.B,[1]:1})'
  assert.equal(transformSync(src,options).code,'class C {\n  "a a" = "a a" /* A */;\n  4 = 1;\n  9 = 5;\n}\nsend({ "a a": new C(), 4: 4 /* B */, 1: 1 });\n')
})

for(const linked of [false,true]) test('TS computed key semantics survive '+(linked?'cross-module':'local')+' enum inlining',()=>{
  const members='enum K {A="__proto__", B="constructor", C="prototype", D="a a", E=4}'
  const app='send({[K.A]:1,[K.D]:2},class {[K.B](){return 3} static [K.E]=4;[K.D]=5},()=>class {static [K.C](){}})'
  for(const minifyWhitespace of [false,true]){
    const code=linked?buildSync({
      files:{'app.ts':'import {K} from "./lib";'+app,'lib.ts':'export '+members},
      entryPoints:['app.ts'],bundle:true,format:'esm',minifySyntax:true,minifyWhitespace,write:false
    }).outputFiles[0].text:transformSync(members+app,{...options,minifyWhitespace}).code
    assert.match(code,/\["__proto__"\]/)
    assert.match(code,/\["constructor"\]/)
    assert.match(code,/\["prototype"\]/)
    assert.doesNotMatch(code,/\["a a"|\[4/)
    let result
    Function('send',code)((...values)=>{result=values})
    const [obj,C,make]=result
    assert.equal(Object.getPrototypeOf(obj),Object.prototype)
    assert.equal(Object.hasOwn(obj,'__proto__'),true)
    assert.equal(obj.__proto__,1)
    assert.equal(obj['a a'],2)
    assert.equal(new C().constructor(),3)
    assert.equal(C[4],4)
    assert.equal(new C()['a a'],5)
    assert.throws(make,TypeError)
  }
})

const link=(files,options={})=>buildSync({
  files,entryPoints:['app.ts'],bundle:true,format:'esm',write:false,...options
}).outputFiles[0].text
test('TS import aliases retain their original values when declarations need distinct names',()=>{
  const code=link({
    'lib.ts':'export let value=3',
    'barrel.ts':'import {value as old} from "./lib"; export let value=old',
    'app.ts':'import {value as copied} from "./barrel"; let value=9; send(copied,{value})'
  })
  assert.match(code,/var value2 = value;/)
  const run=Function('send',code)
  let seen
  run((...values)=>{seen=values})
  assert.deepEqual(seen,[3,{value:9}])
})

test('renamed function declarations preserve recursion, shorthand and fresh-name collisions',()=>{
  const files={
    'lib.ts':'export function count(){return 2}',
    'barrel.ts':'import {count as base} from "./lib";export function count(n){if(n)return count(n-1)+1;return base()} export function check(count2){return [count(1),count2,{count}.count(2)]}',
    'app.ts':'import {count,check} from "./barrel";send(count(2),check(6),count.name)'
  }
  for(const keepNames of [false,true]){
    const code=link(files,{keepNames})
    if(!keepNames)assert.match(code,/function count3\(n\)/)
    let result
    Function('send',code)((...values)=>{result=values})
    assert.deepEqual(result,[4,[3,6,4],keepNames?'count':'count3'])
  }
})

test('aliases cannot capture shadowing parameters or turn a global into a module binding',()=>{
  const code=link({
    'lib.ts':'export function read(){return 3}',
    'barrel.ts':'import {read as base} from "./lib";export function read(){return base()} export function local(read){return [read,base()]}',
    'app.ts':'import {read as other,local} from "./barrel";send(read(),other(),local(4))'
  })
  let result
  Function('send','read',code)((...values)=>{result=values},()=>8)
  assert.deepEqual(result,[8,3,[4,3]])
})

test('jsxDEV elides only the synthetic module self, preserving dynamic and authored receivers',()=>{
  const src='const f=()=> <b/>;function g(){return <i/>}class C{view=<p/>}jsxDEV(1,2,this);send(<x/>,f,g,C)'
  const opts={loader:'tsx',tsconfigRaw:{compilerOptions:{jsx:'react-jsxdev'}}}
  const code=transformSync(src,{...opts,format:'esm'}).code
  assert.equal(code.split('\n')[0],'import { jsxDEV as jsxDEV2 } from "react/jsx-dev-runtime";')
  assert.match(code,/jsxDEV\(1, 2, this\)/)
  assert.equal(code.match(/}, this\)/g)?.length,2)
  assert.equal(transformSync(src,opts).code.match(/}, this\)/g)?.length,4)
  const calls=[]
  let values
  Function('send','jsxDEV','jsxDEV2',code.slice(code.indexOf('\n')))((...v)=>{values=v},()=>{},(...args)=>{calls.push(args);return args[0]})
  const [x,f,g,C]=values
  assert.equal(x,'x')
  assert.equal(f(),'b')
  const receiver={}
  assert.equal(g.call(receiver),'i')
  const instance=new C()
  assert.equal(instance.view,'p')
  assert.deepEqual(calls.map(args=>[args[0],args.length,args[5]]),[
    ['x',5,undefined],['b',5,undefined],['i',6,receiver],['p',6,instance]
  ])
})
