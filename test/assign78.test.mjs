import test from 'node:test'
import assert from 'node:assert/strict'
import {build,buildSync,transformSync} from '../index.mjs'

const bundle=(source,files={})=>buildSync({entryPoints:['app.js'],files:{'app.js':source,...files},
  external:['pkg'],bundle:true,write:false})
const note='Imports are immutable in JavaScript. To modify the value of this import, you must export a setter function in the imported file (e.g. "setLocal") and then import and call that function here instead.'
const site=item=>[item.text,item.location.line,item.location.column,item.location.length]

test('writes to live imported bindings use the local name and the write site',()=>{
  const source='import {x as local} from "pkg";\n([local] = input);\n({y:local} = input);\nfor (local of input) {}\nlocal ||= 0'
  const result=transformSync(source)
  assert.deepEqual(result.warnings.map(w=>[w.id,...site(w)]),[
    ['assign-to-import','This assignment will throw because "local" is an import',2,2,5],
    ['assign-to-import','This assignment will throw because "local" is an import',3,4,5],
    ['assign-to-import','This assignment will throw because "local" is an import',4,5,5],
    ['assign-to-import','This assignment will throw because "local" is an import',5,0,5]
  ])
  assert.deepEqual(result.warnings[0].notes,[{text:note,location:null}])
  assert.deepEqual(transformSync(source,{logOverride:{'assign-to-import':'silent'}}).warnings,[])
  assert.throws(()=>transformSync(source,{logOverride:{'assign-to-import':'error'}}),error=>error.errors.length===4)
  assert.throws(()=>bundle('local++; import local from "pkg"'),error=>{
    assert.deepEqual(error.errors.map(site),[['Cannot assign to import "local"',1,0,5]])
    assert.deepEqual(error.errors[0].notes,[{text:note,location:null}])
    return true
  })
})

test('namespace writes and deletes differ from ordinary imported object mutation',()=>{
  const source='import * as ns from "pkg";\nns.local=1;\ndelete ns["sp ace"];\nns[k]++;\n[ns.item] = data;\n(ns).other += 1'
  assert.deepEqual(transformSync(source).warnings,[])
  assert.throws(()=>bundle(source),error=>{
    assert.deepEqual(error.errors.map(site),[
      ['Cannot assign to import "local"',2,3,5],
      ['Cannot assign to import "sp ace"',3,10,8],
      ['Cannot assign to property on import "ns"',4,0,2],
      ['Cannot assign to import "item"',5,4,4],
      ['Cannot assign to import "other"',6,5,5]
    ])
    assert.equal(error.errors[0].notes[0].text,note)
    assert.equal(error.errors[1].notes[0].text,'Imports are immutable in JavaScript. To modify the value of this import, you must export a setter function in the imported file and then import and call that function here instead.')
    return true
  })
  for(const source of [
    'import x from "pkg"; x.y=1; x[k]++; delete x.y; ({y=x,[x]:z}=value)',
    'import * as x from "pkg"; x.y.z++; x[key].z=0; delete x.y[key]; ({[x[key]]:z}=value)',
    'import * as x from "pkg"; function f(x){x.y++} function g(){x=0;var x} try{} catch(x){x.y=0}',
    'import {x} from "pkg"; {let x; x++} const f=(x)=>++x'
  ]) assert.deepEqual(bundle(source).warnings,[],source)
})

test('independent parser failures accumulate once per module and per entry',()=>{
  const files={'a.js':'import k from "pkg"; k=1','b.js':'import {y} from "pkg"; delete y'}
  assert.throws(()=>bundle("import './a'; import './b'; import './a'",files),error=>{
    assert.deepEqual(error.errors.map(e=>[e.location.file,e.text]),[
      ['a.js','Cannot assign to import "k"'],['b.js','Delete of a bare identifier cannot be used in an ECMAScript module']])
    return true
  })
  assert.throws(()=>buildSync({files:{...files,'c.js':'import z from "pkg"; delete z'},
    entryPoints:['b.js','a.js','c.js'],bundle:false,outdir:'out',write:false}),error=>{
    assert.deepEqual(error.errors.map(e=>e.location.file),['b.js','c.js'])
    assert.deepEqual(error.warnings.map(e=>e.location.file),['a.js'])
    return true
  })
})

test('inlined or lifted constants must retain their read-only semantics',()=>{
  assert.throws(()=>transformSync('const value=1;\nvalue+=1',{minifySyntax:true}),error=>{
    assert.deepEqual(error.errors.map(site),[['Cannot assign to "value" because it is a constant',2,0,5]])
    assert.equal(error.errors[0].notes[0].location.column,6)
    return true
  })
  assert.throws(()=>transformSync('const a=1; using r=open(); a=0;\nfunction f(){const b=1; using s=open(); b=0}',{target:'es2022'}),error=>{
    assert.deepEqual(error.errors.map(e=>e.text),['Cannot assign to "a" because it is a constant'])
    assert.deepEqual(error.warnings.map(e=>e.text),['This assignment will throw because "b" is a constant'])
    return true
  })
  for(const source of ['const x={}; x=2','const x="long"; x++','side(); const x=1; x=2'])
    assert.deepEqual(transformSync(source,{minifySyntax:true}).warnings.map(w=>w.id),['assign-to-constant'])
})

test('switch scanning preserves case tests and fall-through but skips impossible requests',()=>{
  const result=bundle('switch (2) {case 0: require("./missing"); break; default: require("./absent"); break; case test(): require("./first"); case 2: require("./second"); break; case 2: require("./last")}',
    {'first.js':'hit("first")','second.js':'hit("second")'})
  const calls=[]
  const run=Function('test','hit',result.outputFiles[0].text)
  run(()=>2,value=>calls.push(value))
  run(()=>0,value=>calls.push(value))
  assert.deepEqual(calls,['first','second','second'])
  assert.throws(()=>bundle('switch (0){case 0: log(); case 1: require("./live")}'),/Could not resolve/)
})

test('template keys, escaped writes and type-only imports use the original binding',()=>{
  assert.throws(()=>bundle('import * as ns from "pkg";\nns[`box`]++;\nns[dynamic]++'),error=>{
    assert.deepEqual(error.errors.map(site),[
      ['Cannot assign to import "box"',2,3,5],
      ['Cannot assign to property on import "ns"',3,0,2]
    ])
    return true
  })
  assert.deepEqual(bundle('import * as ns from "pkg"; delete ns?.item').warnings,[])
  assert.deepEqual(transformSync('import type {Item} from "pkg"; let Item=0; Item++',{loader:'ts'}).warnings,[])
  const {warnings}=transformSync('import a from "pkg";\nπ(); \\u0061++')
  assert.deepEqual(warnings.map(site),[['This assignment will throw because "a" is an import',2,6,6]])
})

test('dead clauses can contain live function declarations',()=>{
  const text=bundle('switch (1){case 0: function read(){return require("./dep")} break; case 1: consume(read())}',{
    'dep.js':'module.exports=73'
  }).outputFiles[0].text
  let value
  Function('consume',text)(input=>value=input)
  assert.equal(value,73)
})

test('parser errors stop observable file callbacks immediately',async()=>{
  const seen=[]
  const files={'main.js':'import "./a"; import "./b"','a.js':'import x from "pkg"; x++','b.js':'side()'}
  await assert.rejects(build({files,entryPoints:['main.js'],bundle:true,write:false,external:['pkg'],
    plugins:[{name:'observer',setup(api){api.onLoad({filter:/\.js$/},args=>{
      seen.push(args.path.split('/').at(-1))
    })}}]}),/Cannot assign to import "x"/)
  assert.deepEqual(seen,['main.js','a.js'])
})

test('loop bindings are distinct from free names and preserve shorthand keys',()=>{
  const {code}=transformSync('send(value); for(const value of input) send({value})')
  assert.equal(code,'send(value);\nfor (const value2 of input) send({ value: value2 });\n')
  const seen=[]
  Function('send','value','input',code)(item=>seen.push(item),7,[2,3])
  assert.deepEqual(seen,[7,{value:2},{value:3}])
  const direct=transformSync('send(n); for(const n of xs) send(eval("n"))').code
  Function('send','n','xs',direct)(item=>seen.push(item),4,[9])
  assert.deepEqual(seen.slice(-2),[4,9])
  const tdz=transformSync('send(value); for(const value of value) send(value)').code
  assert.throws(()=>Function('send','value',tdz)(()=>{},[1]),ReferenceError)
  const captures=transformSync('send(x); for(const x of items) send(()=>({x,x2}))').code
  const closures=[]
  Function('send','x','x2','items',captures)(f=>closures.push(f),7,11,[1,2])
  assert.equal(closures.shift(),7)
  assert.deepEqual(closures.map(f=>f()),[{x:1,x2:11},{x:2,x2:11}])
})

test('nested returns can share a static dependency factory, outer returns keep the entry wrapper',()=>{
  const files={'meta.js':'module.exports=8'}
  const code=bundle('send(()=>{ return require("./meta") }); send(()=>{return require("./meta")})',files).outputFiles[0].text
  assert.match(code,/var require_meta = __commonJS\(/)
  const seen=[]
  Function('send',code)(f=>seen.push(f()))
  assert.deepEqual(seen,[8,8])
  const returned=buildSync({entryPoints:['app.js'],bundle:true,format:'cjs',write:false,
    files:{...files,'app.js':'send(require("./meta")); return; send("unreachable")'}}).outputFiles[0].text
  Function('send',returned)(value=>seen.push(value))
  assert.deepEqual(seen,[8,8,8])
})
