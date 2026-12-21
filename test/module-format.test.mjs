import {test} from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {spawnSync} from 'node:child_process'
import {build,buildSync,transform,transformSync} from '../index.mjs'

const load = src => import('data:text/javascript,' + encodeURIComponent(src))
test('keepNames uses the default export name before evaluation of static initializers',async()=>{
  for(const target of ['esnext','es2015']) for(const expr of [
    'function(){}','(function(){})','()=>0','async () => 1','class {static seen=this.name}', '(class { x=1; static seen=this.name })',
  ]) {
    const files={'entry.js':'export default '+expr}
    const {outputFiles:[file]}=await build({files,entryPoints:['entry.js'],target,minify:true,keepNames:true})
    const value=(await load(file.text)).default
    assert.equal(value.name,'default',expr)
    if(expr.includes('seen'))assert.equal(value.seen,'default',expr)
  }
  for(const expr of ['function Named(){}','class Named{}','class {static name="Named"}']) {
    const {outputFiles:[file]}=await build({stdin:{contents:'export default '+expr},bundle:true,format:'esm',keepNames:true,target:'es6'})
    assert.equal((await load(file.text)).default.name,'Named')
  }
})

test('keepNames follows NamedEvaluation for initializers, destructuring, methods and assignments',async()=>{
  const src='let a,b; ({a=()=>42,x:b=class {static seen=this.name}}={});const obj={key:class{ x=1 },f(){}};obj.other=class{y=1};'+
    'const [g=function(){}]=[];return [a.name,b.name,b.seen,obj.key.name,obj.other.name,obj.f.name,g.name]'
  for(const target of ['esnext','es2015']) for(const minify of [false,true]){
    const {code}=await transform(src,{target,minify,keepNames:true})
    assert.deepEqual(Function(code)(),['a','b','b','key','','f','g'])
  }
  assert.throws(()=>transformSync('const obj={f=1}'),SyntaxError)
  assert.throws(()=>transformSync('',{keepNames:'true'}),/keepNames/)
  assert.throws(()=>transformSync('',{keepNames:true,target:'chrome36'}),/keep names/)
})

test('transform format converts imports and re-exports without reading or running dependencies',async()=>{
  const source='import value,{n as y} from "pkg"; export * from "pkg";export {n as renamed} from "pkg";export const sum=value+y;'
  for(const format of ['iife','cjs'])for(const minify of [false,true]) {
    const {code}=await transform(source,{format,minify,globalName:format==='iife'?'App':undefined})
    const calls=[]
    const dep={__esModule:true,default:40,n:2}
    const scope={module:{exports:{}},require:path=>{calls.push(path);return dep}}
    vm.runInNewContext(code,scope)
    assert.deepEqual(calls,['pkg'])
    const out=format==='iife'?scope.App:scope.module.exports
    assert.equal(out.sum,42)
    assert.equal(out.n,2)
    assert.equal(out.renamed,2)
    assert.equal(Object.hasOwn(out,'default'),false)
    dep.n=3
    assert.equal(out.n,3)
    assert.equal(out.renamed,3)
    assert.equal(out.sum,42)
  }
})

test('CommonJS mutable local exports use getters and namespace imports keep identity',()=>{
  const source='import * as ns from "data"; export {ns}; export let count=1; export function next(){count++}'
  const {code}=transformSync(source,{format:'cjs'})
  const module={exports:{}}
  const ns={value:42}
  Function('module','exports','require',code)(module,module.exports,()=>ns)
  assert.equal(module.exports.ns.value,42)
  assert.equal(module.exports.count,1)
  module.exports.next()
  assert.equal(module.exports.count,2)
  assert.equal(Object.getOwnPropertyDescriptor(module.exports,'__esModule').enumerable,false)
})

test('globalName parses property paths, protects existing objects, rejects executable fragments',async()=>{
  for(const supported of [undefined,{'logical-assignment':false}]) {
    const options={format:'iife',globalName:'app["some text"].π',supported}
    const {code}=await transform('export default 42',options)
    const scope={app:{old:true}}
    vm.runInNewContext(code,scope)
    assert.equal(scope.app.old,true)
    assert.equal(scope.app['some text'].π.default,42)
    if(supported)assert.doesNotMatch(code,/\|\|=/)
    const {outputFiles:[file]}=await build({...options,entryPoints:['main.js'],files:{'main.js':'export const answer=42'}})
    vm.runInNewContext(file.text,scope)
    assert.equal(scope.app['some text'].π.answer,42)
  }
  for(const name of ['x;evil()','obj[key()]','bad["x"];foo()','foo..x','a.__proto__.x','a["constructor"].prototype.x','a["\\x5f_proto__"].x']) {
    await assert.rejects(transform('export default 1',{format:'iife',globalName:name}),/global|identifier/i,name)
  }
})

test('IIFE shakes unused declarations by default but respects an explicit override',()=>{
  assert.equal(transformSync('var unused = 123',{format:'iife'}).code,'(() => {\n})();\n')
  assert.equal(transformSync('var unused = 123',{format:'iife',treeShaking:false}).code,'(() => {\n  var unused = 123;\n})();\n')
  assert.throws(()=>transformSync('export default 1',{format:'other'}),/format/i)
  assert.equal(transformSync('export * from "pkg"',{format:'esm'}).code,'export * from "pkg";\n')
})

test('CLI transforms non-bundled external imports to CommonJS and keeps anonymous names',()=>{
  const p=spawnSync(process.execPath,['bin/rattlebuild.mjs','--format=cjs','--keep-names'],{
    input:'import {n} from "pkg";export default function(){return n}',encoding:'utf8'})
  assert.equal(p.status,0,p.stderr)
  const mod={exports:{}}
  Function('module','exports','require',p.stdout)(mod,mod.exports,()=>({n:42}))
  assert.equal(mod.exports.default.name,'default')
  assert.equal(mod.exports.default(),42)
})

test('format conversion keeps data values, protects computed JSON keys and leaves CSS alone',()=>{
  for (const format of ['iife','cjs']) for (const minify of [false,true]) {
    const options={format,globalName:format==='iife'?'Data':undefined,minify}
    for(const loader of ['text','json']) {
      const {code}=transformSync(loader==='text'?'a\nb':'{"__proto__":{"n":42}}',{...options,loader})
      const context={module:{}}
      vm.runInNewContext(code,context)
      const data=format==='iife'?context.Data:context.module.exports
      if(loader==='text') assert.equal(data,'a\nb')
      else {
        assert.equal(Object.hasOwn(data,'__proto__'),true)
        assert.equal(data.__proto__.n,42)
        assert.equal(data.n,undefined)
      }
    }
    const style=transformSync('a{color:red}',{...options,loader:'css'})
    assert.equal(style.code,minify?'a{color:red}\n':'a {\n  color: red;\n}\n')
  }
})

test('IIFE global assignment follows a hashbang instead of invalidating the first line',()=>{
  const {code}=transformSync('#!/usr/bin/env node\nexport default 42',{format:'iife',globalName:'Tool'})
  assert.ok(code.startsWith('#!/usr/bin/env node\n'))
  const scope={}
  vm.runInNewContext(code,scope)
  assert.equal(scope.Tool.default,42)
})

test('re-exported import bindings observe later writes in either declaration order',()=>{
  for(const bundle of [false,true]) for(const first of [false,true]){
    const clauses=['export { tick, value as n };','import {value,tick} from "./lib";']
    const contents=(first?clauses:clauses.reverse()).join('')
    const lib={value:1,tick(){lib.value++}}
    const code=bundle?buildSync({format:'cjs',entryPoints:['main.js'],files:{
      'lib.js':'export let value=1; export function tick(){value++}','main.js':contents
    }}).outputFiles[0].text:transformSync(contents,{format:'cjs'}).code
    const mod={exports:{}}
    Function('module','require',code)(mod,()=>lib)
    assert.equal(mod.exports.n,1)
    mod.exports.tick()
    assert.equal(mod.exports.n,2)
  }
})

test('keepNames validates configurability and accepts an explicit feature override',()=>{
  assert.throws(()=>transformSync('function f(){}',{keepNames:true,target:'es2018',supported:{'function-name-configurable':false}}),
    /"es2018" \+ 1 override/)
  assert.equal(transformSync('function f(){}',{keepNames:true,supported:{'function-name-configurable':true}}).code,'function f() {\n}\n')
})

test('converted ESM has undefined top-level this and can shadow CommonJS wrapper parameters',()=>{
  const contents='import { answer } from "./lib"; export const module=answer, exports=2, require=3; export default this;'
  for(const bundle of [true,false]) for(const format of ['cjs','iife']) for(const minify of [true,false]){
    const opts={format,minify,globalName:format==='iife'?'Result':undefined}
    const code=bundle?buildSync({...opts,files:{'main.js':contents,'lib.js':'export const answer=42'},entryPoints:['main.js']}).outputFiles[0].text
      :transformSync(contents,opts).code
    const context={module:{exports:{}},require:()=>({answer:42})}
    if(format==='iife') vm.runInNewContext(code,context)
    else Function('module','exports','require',code).call(context.module.exports,context.module,context.module.exports,context.require)
    const out=format==='iife'?context.Result:context.module.exports
    assert.deepEqual([out.module,out.exports,out.require,out.default],[42,2,3,undefined])
  }
})

test('global paths keep the arrow IIFE when lexical this is unused and quote astral root keys',()=>{
  const plain=transformSync('export default 42',{format:'iife',globalName:'this.demo'}).code
  assert.ok(plain.startsWith('this.demo = (() => {\n'), plain)
  for (const charset of ['ascii','utf8']) {
    const {code}=transformSync('export default 42',{format:'iife',globalName:'𐀀.api',charset})
    if(charset==='ascii') assert.ok(code.startsWith('(this["\\uD800\\uDC00"] ||= {}).api = (() => {\n'),code)
    const scope={}
    vm.runInNewContext(code,scope)
    assert.equal(scope['𐀀'].api.default,42)
  }
})
