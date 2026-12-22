import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,printBundle,transformSync} from '../index.mjs'

const input='namespace Tools {export let run=()=>{}; export function parse(){} export class Item {} }'
const settings=(src,target)=>({files:{'app.ts':src},entryPoints:['app.ts'],bundle:true,format:'esm',write:false,keepNames:true,target})
const print=target=>printBundle(settings(input,target)).outputFiles[0].text
test('keepNames records namespace function, arrow, and class names before helper linking',()=>{
  for(const target of ['esnext','es2015']){
    const text=print(target)
    assert.match(text,/Tools2\.run = \/\* @__PURE__ \*\/ __name\(\(\) => \{\n  \}, "run"\);/)
    assert.match(text,/Tools2\.parse = parse;\n  __name\(parse, "parse"\);/)
    assert.doesNotMatch(text,/function __name\(/)
    if(target==='esnext')assert.match(text,/static \{\n      __name\(this, "Item"\);/)
    else assert.match(text,/const _Item = class _Item \{\n  \};\n  __name\(_Item, "Item"\);\n  let Item = _Item;\n  Tools2\.Item = _Item;/)
  }
})

test('namespace helpers avoid local collisions and preserve explicitly named initializers',()=>{
  for(const target of ['esnext','es2015']){
    const source='const __name=4,_Item=5;'+input+'namespace Tools {export const task=function special(){};export const step=function(){} } send(Tools,__name,_Item)'
    const code=buildSync(settings(source,target)).outputFiles[0].text
    let values
    Function('send',code)((...args)=>{values=args})
    const [api,...names]=values
    assert.deepEqual(names,[4,5])
    assert.deepEqual([api.run.name,api.parse.name,api.Item.name,api.task.name,api.step.name],['run','parse','Item','special','step'])
    assert.equal(Object.getOwnPropertyDescriptor(api.run,'name').configurable,true)
    assert.equal(Object.getOwnPropertyDescriptor(api.run,'name').enumerable,false)
  }
  assert.doesNotMatch(transformSync(input,{loader:'ts'}).code,/__name/)
})

test('preserving names leaves class static overrides and class self-references alone',()=>{
  const src='namespace Group { export class A {static name="one"} export class B { static read(){return B} } }return [Group.A.name,Group.B.read()===Group.B]'
  for(const target of ['esnext','es2015'])assert.deepEqual(Function(transformSync(src,{loader:'ts',keepNames:true,target}).code)(),['one',true])
})
