import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

function compile(source,extra={},entry='app.js',files={}){
  return buildSync({files:{[entry]:source,...files},entryPoints:[entry],write:false,bundle:true,format:'esm',...extra})
}
function errors(run){
  try{run()} catch(e){assert.ok(e.errors?.length,e.message);return e.errors}
  assert.fail('expected a compilation error')
}
const span=({location:l})=>l&&[l.file,l.line,l.column,l.length]
const id='commonjs-variable-in-esm'

test('a module marker can follow a return in a nested statement',()=>{
  const cases=[
    ['import "m"',6,'the "import" keyword'],
    ['export {}',6,'the "export" keyword'],
    ['await go()',5,'the top-level "await" keyword'],
    ['import . meta',13,'the use of "import.meta"'],
  ]
  for(const [marker,length,reason] of cases){
    const code='if("猫"){return 1}\r\nreturn;\n'+marker
    const failures=errors(()=>compile(code,{bundle:false,format:undefined}))
    assert.deepEqual(failures.map(span),[['app.js',1,10,6],['app.js',2,0,6]])
    for(const item of failures){
      assert.equal(item.text,'Top-level return cannot be used inside an ECMAScript module')
      assert.equal(item.notes[0].text,'This file is considered to be an ECMAScript module because of '+reason+' here:')
      assert.deepEqual(span(item.notes[0]),['app.js',3,0,length])
    }
  }
  const [typed]=errors(()=>transformSync('import type {T} from "pkg";return 1',{loader:'ts'}))
  assert.deepEqual(span(typed),['<stdin>',1,27,6])
  assert.match(typed.notes[0].text,/"import" keyword/)
})

test('a script may return to its caller and module functions keep their own return context',async()=>{
  assert.equal(Function(transformSync('if (true) {return 7}').code)(),7)
  const source='export function f(){return 2} export const g=()=>{return 3};export class A{m(){return 4}}'
  const m=await import('data:text/javascript,'+encodeURIComponent(transformSync(source).code))
  assert.deepEqual([m.f(),m.g(),new m.A().m()],[2,3,4])
  assert.throws(()=>transformSync('class A{static {return}};export {}'),/return statement/)
  assert.doesNotThrow(()=>transformSync('import x = require("dep");return x',{loader:'ts'}))
})

test('warn once per unbound CommonJS export writer while converting or bundling ESM',()=>{
  const source='if(false) module.exports=0;\nexports.x=2;exports.x=3;\nmodule.exports.y=4;module.exports=5;\nexport let value=7'
  for(const bundle of [false,true]){
    const {warnings}=compile(source,{bundle,format:'cjs'})
    assert.deepEqual(warnings.map(span),[['app.js',2,0,7],['app.js',3,0,6]])
    for(const [index,name] of ['exports','module'].entries()){
      const warning=warnings[index]
      assert.equal(warning.id,id)
      assert.equal(warning.text,'The CommonJS "'+name+'" variable is treated as a global variable in an ECMAScript module and may not work as expected')
      assert.equal(warning.notes[0].text,'This file is considered to be an ECMAScript module because of the "export" keyword here:')
      assert.deepEqual(span(warning.notes[0]),['app.js',4,0,6])
    }
    assert.deepEqual(compile(source,{bundle,format:'cjs',logOverride:{[id]:'silent'}}).warnings,[])
    assert.equal(errors(()=>compile(source,{bundle,format:'cjs',logOverride:{[id]:'error'}}))[0].id,id)
  }
  assert.deepEqual(transformSync(source).warnings,[])
})

test('local declarations and CommonJS with an import do not produce global export warnings',()=>{
  const source='export function f(module){module.exports=1;exports.x=2;var exports} {const exports={};exports.y=0} console.log(typeof module,typeof exports)'
  assert.deepEqual(compile(source).warnings,[])
  assert.deepEqual(compile('import {x} from "./dep";module.exports=x',{},'app.js',{'dep.js':'export const x=7'}).warnings,[])
  const out=compile('export const n=3;if(false)exports.x=4;obj.module.exports=2;module.other=3;exports.x+=1')
  assert.deepEqual(out.warnings,[])
})

test('package type sets ESM exports and points to the type value, with TS-specific guidance',()=>{
  const files={'package.json':'{"name":"module",\n "type": "module"}'}
  for(const entry of ['src/entry.js','src/entry.ts']){
    const {warnings,outputFiles}=compile('module.exports=null',{},entry,files)
    assert.deepEqual(warnings.map(span),[[entry,1,0,6]])
    assert.equal(warnings[0].id,id)
    assert.deepEqual(span(warnings[0].notes[0]),['package.json',2,9,8])
    assert.equal(warnings[0].notes[0].text,'This file is considered to be an ECMAScript module because the enclosing "package.json" file sets the type of this file to "module":')
    const expected='Node\'s package format requires that CommonJS files in a "type": "module" package use the ".cjs" file extension.'
    assert.deepEqual(warnings[0].notes[1],{location:null,text:expected+(entry.endsWith('.ts')?' If you are using TypeScript, you can use the ".cts" file extension with esbuild instead.':'')})
    const host={}
    Function('module',outputFiles[0].text)(host)
    assert.equal(host.exports,null)
  }
  assert.deepEqual(compile('module.exports=1',{},'entry.cjs',files).warnings,[])
  assert.deepEqual(compile('module.exports=1',{},'src/entry.js',{...files,'src/package.json':'{"type":"commonjs"}'}).warnings,[])
})

test('pre-link host imports and executable CommonJS both read external values lazily',()=>{
  const source='import {amount} from "remote";exports.first=amount;module.exports.second=amount'
  for(const bundle of [false,true]){
    const options={format:'cjs',bundle,files:{'app.js':source},entryPoints:['app.js'],write:false}
    if(bundle) options.external=['remote']
    const plan=printBundle(options)
    assert.deepEqual(plan.warnings,[])
    assert.equal(plan.outputFiles[0].text,(bundle?'// app.js\n':'')+
      'var import_remote = require("remote");\nexports.first = import_remote.amount;\nmodule.exports.second = import_remote.amount;\n')
    const host={exports:{}}
    let reads=0,loads=0
    Function('module','exports','require',buildSync(options).outputFiles[0].text)(host,host.exports,name=>{
      assert.equal(name,'remote')
      loads++
      return {get amount(){return ++reads}}
    })
    assert.deepEqual(host.exports,{first:1,second:2})
    assert.equal(loads,1)
  }
})

test('assignment warnings follow control flow and explain explicit file extensions',()=>{
  const source='export {};false && (module.exports=1);true ? 0 : exports.x=2'
  for(const bundle of [false,true])assert.deepEqual(compile(source,{bundle,format:'cjs'}).warnings,[])
  const result=transformSync('(module.exports).value=1;exports.x=2',{format:'cjs',sourcefile:'view.mjs'})
  assert.deepEqual(result.warnings.map(span),[['view.mjs',1,1,6],['view.mjs',1,25,7]])
  assert.deepEqual(result.warnings[0].notes,[{text:'This file is considered to be an ECMAScript module because the file name ends in ".mjs".',location:null}])
})

test('negated literal branches cannot consume the first reachable warning for a name',()=>{
  const source='export {};if(!1)exports.skip=1;else exports.take=2;\nif(!0)module.exports=3;else module.exports=4'
  for(const bundle of [false,true]){
    const {warnings}=compile(source,{bundle,format:'cjs'})
    assert.deepEqual(warnings.map(span),[['app.js',1,36,7],['app.js',2,6,6]])
  }
})
