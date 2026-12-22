import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

test('readable sibling expression names separate ordinary functions and generators',async()=>{
  const text='return [function step(){return step}, function* step(){yield step}, async function step(){return step}, async function* step(){yield step}]'
  const code=transformSync(text).code
  const f=Function(code)()
  assert.deepEqual(f.map(x=>x.name),['step','step2','step3','step4'])
  assert.equal(f[0](),f[0])
  assert.equal(f[1]().next().value,f[1])
  assert.equal(await f[2](),f[2])
  assert.equal((await f[3]().next()).value,f[3])
  assert.deepEqual(Function(transformSync(text,{keepNames:true}).code)().map(x=>x.name),['step','step','step','step'])
})
test('readable names preserve shorthand keys, free names and recursive references',()=>{
  const s='const f2=4;return [function f(){},function f(n){return n?f(n-1):{f,f2}}]'
  const [a,b]=Function(transformSync(s).code)()
  assert.deepEqual([a.name,b.name],['f','f3'])
  assert.deepEqual(b(3),{f:b,f2:4})
})
test('pass-through output names sibling expressions independently in different scopes',()=>{
  const s='function a(){return [function n(){},function n(){}]} function b(){return [function n(){},function n(){}]} record([...a(),...b()])'
  const output=buildSync({files:{'a.js':s},entryPoints:['a.js'],write:false,bundle:false}).outputFiles[0].text
  let names
  Function('record',output)(f=>names=f.map(x=>x.name))
  assert.deepEqual(names,['n','n2','n','n2'])
})
test('dynamic lookup, declarations and parameters shadowing the expression stay valid',()=>{
  const code=transformSync('function g(g){return g} return [function g(){},function g(g){return g},function g(){return eval("g")},g]').code
  const arr=Function(code)()
  assert.equal(arr[1](7),7)
  assert.equal(arr[2](),arr[2])
  assert.equal(arr[3](9),9)
  const outer=Function(transformSync('return [function item(){}, function item(){let value=item;function g(item){return item}return [value,g(3)]}]').code)()
  assert.deepEqual(outer[1](),[outer[1],3])
})
test('renaming a parent does not take over the name of a nested expression',()=>{
  const code=transformSync('return [function f(){},function f(x=f){return [x,function f(){return f},function f(){return f}]}]').code
  const parent=Function(code)()[1]
  const [self,first,second]=parent()
  assert.equal(self,parent)
  assert.equal(first(),first)
  assert.equal(second(),second)
})
