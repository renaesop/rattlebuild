import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

function execute(text) {
  const host={exports:null}
  Function('module',text)(host)
  return host.exports
}

test('TypeScript export assignments use the host module when a local has the same name',()=>{
  for(const minify of [false,true]){
    const files={'entry.js':'module.exports=require("./a")','a.ts':'let module=123; export = module'}
    const {outputFiles}=buildSync({files,entryPoints:['entry.js'],bundle:true,format:'cjs',write:false,minify})
    assert.equal(execute(outputFiles[0].text),123)
  }
})

test('renaming the TS export assignment preserves lexical captures, property keys and shorthand',()=>{
  const source='export = {module, module2, read, pick, obj:obj.module}; const module:number=3, module2=4; let obj={module:6}; function read(){return module} function pick(module:number){return {module}}'
  for(const minify of [false,true]){
    const v=execute(transformSync(source,{loader:'ts',minify}).code)
    assert.deepEqual([v.module,v.module2,v.read(),v.pick(8),v.obj],[3,4,3,{module:8},6])
  }
})

test('unshadowed CommonJS reads and nested parameters keep their own bindings',()=>{
  const source='function pick(module:number){return module} export = [module.exports, pick(9)]'
  assert.deepEqual(execute(transformSync(source,{loader:'ts'}).code),[null,9])
})

test('TypeScript export assignments preserve destructuring and enum initialization',()=>{
  const source='enum Flag { Set=2 } const {module}={module:Flag.Set}; export = {module, count:Flag.Set}'
  assert.deepEqual(execute(transformSync(source,{loader:'ts'}).code),{module:2,count:2})
})

test('TS export assignment does not rewrite inner module locals, assignments, methods or labels',()=>{
  const source='let module=3; ({module}={module:4}); function read(){var module=7;return module} const obj={module(){return module}}; module: { break module } export = [read(),obj.module(),module]'
  assert.deepEqual(execute(transformSync(source,{loader:'ts'}).code),[7,4,4])
})

test('a direct eval cannot silently capture a different module after lowering',()=>{
  assert.throws(()=>transformSync('let module=3; export = eval("module")',{loader:'ts'}),/Cannot rename a local module binding/)
})

test('renaming module retains JSX call offsets and enum reads after type erasure',()=>{
  for(const minify of [false,true]){
    const src='let module=7;enum E{X="div"} const x=<E.X/>; export=[module,x,E.X,{module}]'
    const {code}=transformSync(src,{loader:'tsx',minify})
    const host={exports:null}
    Function('module','React',code)(host,{createElement:x=>x})
    assert.deepEqual(host.exports,[7,'div','div',{module:7}])
  }
})
