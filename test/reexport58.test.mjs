import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync, transformSync} from '../index.mjs'

function emit(source,mode,minifyWhitespace=false) {
  if (mode==='transform') return transformSync(source,{format:'cjs',minifyWhitespace}).code
  const bundle=mode==='bundle'
  return buildSync({files:{'entry.js':source},entryPoints:['entry.js'],bundle,format:'cjs',
    ...(bundle?{external:['pkg']}:{}),write:false,minifyWhitespace}).outputFiles[0].text
}
function load(code,dep) {
  const mod={exports:{}},calls=[]
  Function('module','require',code)(mod,path=>{calls.push(path);return dep})
  assert.deepEqual(calls,['pkg'])
  return mod.exports
}

for(const mode of ['transform','convert','bundle']) {
  test(mode+' forwards non-enumerable own properties without reading them eagerly',()=>{
    for(const compact of [true,false]){
      const code=emit('export * from "pkg"',mode,compact)
      let n=40,reads=0
      const dep=Object.create({inherited:123})
      Object.defineProperties(dep,{
        current:{enumerable:true,get(){assert.equal(this,dep);reads++;return n}},
        hidden:{get(){assert.equal(this,dep);reads++;return n+2}},
        ['__proto__']:{value:99,enumerable:true},default:{value:11,enumerable:true},
        __esModule:{value:false,enumerable:true},[Symbol('x')]:{value:12,enumerable:true}
      })
      const out=load(code,dep)
      assert.equal(reads,0)
      assert.equal(Object.getPrototypeOf(out),Object.prototype)
      assert.equal(Object.hasOwn(out,'__proto__'),true)
      assert.equal(out.__proto__,99)
      assert.equal(out.__esModule,true)
      assert.deepEqual(Object.keys(out).sort(),['__proto__','current'])
      assert.equal(Object.hasOwn(out,'default'),false)
      assert.equal(Object.hasOwn(out,'inherited'),false)
      assert.deepEqual(Object.getOwnPropertySymbols(out),[])
      const d=Object.getOwnPropertyDescriptor(out,'hidden')
      assert.equal(d.enumerable,false)
      assert.equal(d.configurable,false)
      assert.equal(typeof d.get,'function')
      assert.equal(d.set,undefined)
      assert.equal(out.hidden,42)
      assert.equal(out.current,40)
      n=11
      assert.equal(out.hidden,13)
      assert.equal(reads,3)
    }
  })

  test(mode+' ignores null and primitive dependencies when re-exporting a star',()=>{
    const code=emit('export * from "pkg"',mode)
    for (const dep of [null,undefined,'string',123,false,Symbol('x')]) {
      assert.deepEqual(Object.getOwnPropertyNames(load(code,dep)),['__esModule'])
    }
  })

  test(mode+' tolerates a descriptor disappearing between ownKeys and lookup',()=>{
    const dep=new Proxy({},{ownKeys(){return ['removed']},getOwnPropertyDescriptor(){return undefined}})
    const result=load(emit('export * from "pkg"',mode),dep)
    assert.equal(Object.hasOwn(result,'removed'),true)
    assert.equal(result.removed,undefined)
    assert.deepEqual(Object.keys(result),['removed'])
  })
}

test('conversion publishes getters before evaluation and keeps host names out of generated locals',()=>{
  const source='export * as require from "pkg";export * as module from "pkg";export * from "pkg";export {value as "x-y",value as "__proto__"} from "pkg"'
  for(const compact of [false,true]) {
    const mod={exports:{}},dep={value:7},calls=[]
    Function('module','require',emit(source,'convert',compact))(mod,path=>{
      calls.push(path)
      assert.equal(typeof Object.getOwnPropertyDescriptor(mod.exports,'x-y').get,'function')
      return dep
    })
    assert.deepEqual(calls,['pkg'])
    const api=mod.exports
    assert.equal(api.require.default,dep)
    assert.equal(api.require,api.module)
    assert.equal(Object.getPrototypeOf(api),Object.prototype)
    assert.equal(api.__proto__,7)
    dep.value=42
    assert.equal(api.require.value,42)
    assert.equal(api['x-y'],42)
    assert.equal(api.value,42)
  }
})

test('non-bundled paths stay unresolved and evaluation errors propagate to the caller',()=>{
  const code=emit('export {default as answer} from "./missing?raw=a%20b&n=2#part"','convert')
  const error=new Error('loader failed')
  let seen
  assert.throws(()=>Function('module','require',code)({exports:{}},path=>{seen=path;throw error}),e=>e===error)
  assert.equal(seen,'./missing?raw=a%20b&n=2#part')
})
