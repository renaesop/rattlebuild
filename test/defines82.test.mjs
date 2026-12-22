import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

test('defines match optional static property paths before optional chain lowering',()=>{
  const source=`return [system?.config?.mode,system.config?.['mode'],system?.["config"].mode,
    system?.[getKey()]?.mode, ((system)=>system?.config?.mode)({config:{mode:6}})]`
  for(const target of ['es2019','esnext']) {
    const {code}=transformSync(source,{target,define:{'system.config.mode':'7'}})
    let calls=0
    const read=Function('system','getKey',code)
    assert.deepEqual(read(null,()=>{calls++}),[7,7,7,undefined,6])
    assert.equal(calls,0)
    assert.deepEqual(read({config:{mode:5}},()=>{calls++;return 'config'}),[7,7,7,5,6])
    assert.equal(calls,1)
  }
})

test('substitution stops at optional calls and preserves receiver and delete behavior',()=>{
  const {code}=transformSync(`
    const a=store?.shared.get()
    const b=(store?.shared)["get"]()
    const c=store?.(42)
    const d=delete store?.shared.value
    return [a,b,c,d]
  `,{define:{'store.shared':'receiver'}})
  const receiver={value:5,get(){return this.value}}
  assert.deepEqual(Function('receiver','store',code)(receiver,null),[5,5,undefined,true])
  assert.equal(Object.hasOwn(receiver,'value'),false)
})

test('an unsupported import.meta is diagnosed only for references surviving define',()=>{
  const files={'input.js':'console.log(import.meta.version, import.meta.url)'}
  const result=buildSync({files,entryPoints:['input.js'],write:false,bundle:true,format:'esm',
    supported:{'import-meta':false},define:{'import.meta.version':'9'}})
  assert.equal(result.warnings.length,1)
  const [{id,location}]=result.warnings
  assert.equal(id,'empty-import-meta')
  assert.deepEqual([location.file,location.line,location.column,location.length],['input.js',1,33,11])
  assert.match(result.outputFiles[0].text,/console\.log\(9, import_meta\.url\)/)
})

test('writes to define aliases reach their lvalues and writes to constants warn at the original token',()=>{
  const source=`const π=0; label=4; flags["count"] += 1; flags.id = 7;
    flags['id']++; record(label,flags.count)`
  const options={sourcefile:'sample.js',define:{label:'target.value','flags.count':'total','flags.id':'null'}}
  const {code,warnings}=transformSync(source,options)
  const observed=[],target={},flags={id:1}
  Function('record','target','flags','total',code)((...x)=>observed.push(x),target,flags,8)
  assert.deepEqual([target,flags,observed],[{value:4},{id:8},[[4,9]]])
  assert.deepEqual(warnings.map(({id,text,location})=>[id,text,location.file,location.line,location.column,location.length]),[
    ['assign-to-define','Suspicious assignment to defined constant "flags.id"','sample.js',1,42,8],
    ['assign-to-define',`Suspicious assignment to defined constant "flags['id']"`,'sample.js',2,4,11],
  ])
  assert.match(warnings[0].notes[0].text,/^The expression "flags.id" has been configured/)
  assert.equal(warnings[0].notes[0].location,null)
  assert.deepEqual(transformSync(source,{...options,logOverride:{'assign-to-define':'silent'}}).warnings,[])
  assert.throws(()=>transformSync(source,{...options,logOverride:{'assign-to-define':'error'}}),e=>
    e.errors?.length===2 && e.errors[0].id==='assign-to-define')
})

test('an assignment to a shorter path, delete, shadowing and writable aliases stay distinct',()=>{
  const options={define:{flags:'box','flags.id':'2',alias:'count'}}
  const source=`
    function local(alias,flags){alias=3;flags.id=7;return alias}
    alias++;delete flags.id
    return [count,local(0,{})]
  `
  const {code,warnings}=transformSync(source,options)
  assert.deepEqual(warnings,[])
  const box={id:7}
  assert.deepEqual(Function('box','count',code)(box,4),[5,3])
  assert.deepEqual(box,{})
})

test('injection assignment errors identify the correct provider and public name',()=>{
  for(const bundle of [false,true]){
    const files={
      'input.js':'number=3; proxy.value=4; forwarded=5',
      'first.js':'export let number=0',
      'second.js':'let local=1;export { local as "proxy.value" }',
    }
    assert.throws(()=>buildSync({files,entryPoints:['input.js'],inject:['./first.js','./second.js'],
      write:false,define:{forwarded:'proxy.value'},bundle}),failure=>{
      assert.equal(failure.errors.length,3)
      const sites=failure.errors.map(({location,notes,id})=>{
        assert.equal(id,'')
        assert.equal(notes.length,1)
        return [location.file,location.column,notes[0].text,notes[0].location.file,notes[0].location.column]
      })
      assert.deepEqual(sites,[
        ['input.js',0,'The symbol "number" was exported from "first.js" here:','first.js',11],
        ['input.js',10,'The symbol "proxy.value" was exported from "second.js" here:','second.js',30],
        ['input.js',25,'The symbol "proxy.value" was exported from "second.js" here:','second.js',30],
      ])
      return true
    })
  }
})

test('destructuring computed keys are reads while shorthand defaults write through aliases',()=>{
  const source=`
    const box={}
    ;({[FIELD]:box.read,nested:{alias=8}}=data)
    return [box.read,box.value,(( {alias=2} )=>alias)({})]
  `
  const {code,warnings}=transformSync(source,{define:{FIELD:'"actual"',alias:'box.value'}})
  assert.deepEqual(warnings,[])
  assert.deepEqual(Function('data',code)({actual:5,nested:{}}),[5,8,2])
  assert.deepEqual(Function('data',code)({actual:5,nested:{alias:9}}),[5,9,2])
  assert.equal(transformSync('({alias=1}=data)',{define:{alias:'3'}}).warnings[0].id,'assign-to-define')
})

test('destructuring analysis leaves computed properties available to the enum linker',async()=>{
  const files={
    'input.ts':'import {Fields} from "./names"; export const item={ [Fields.title]: 3, [Fields.id]: 4 }',
    'names.ts':'export const enum Fields { title="title",id=10 }',
  }
  const code=buildSync({files,entryPoints:['input.ts'],bundle:true,write:false,format:'esm',
    minifySyntax:true}).outputFiles[0].text
  assert.match(code,/\{ title: 3, 10: 4 \}/)
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(code))).item,{title:3,10:4})
})
