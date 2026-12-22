import assert from 'node:assert/strict'
import test from 'node:test'
import {buildSync,transformSync} from '../index.mjs'

const load=code=>import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
const options={loader:'json',format:'esm',sourcefile:'icons.json'}

test('JSON module names follow the source and target for both API paths',()=>{
  const source='{"size":12,"fill-color":true}'
  for(const enabled of [false,true]){
    const supported={'arbitrary-module-namespace-names':enabled}
    const expected=enabled
      ? 'var size = 12;\nvar fill_color = true;\nvar icons_default = { size, "fill-color": fill_color };\nexport {\n  icons_default as default,\n  fill_color as "fill-color",\n  size\n};\n'
      : 'var size = 12;\nvar icons_default = { size, "fill-color": true };\nexport {\n  icons_default as default,\n  size\n};\n'
    assert.equal(transformSync(source,{...options,supported}).code,expected)
    const result=buildSync({files:{'/icons.json':source},entryPoints:['/icons.json'],bundle:false,
      format:'esm',write:false,supported,outfile:'/out.js'})
    assert.equal(result.outputFiles[0].text,expected)
  }
})

test('named members reuse the final value and avoid strict-mode and generated bindings',async()=>{
  const input='{"x-y":0,"x\\u002dy":{"ok":true},"x_y":2,"icons_default":3,"icons_default2":4,"class":5,"await":6,"arguments":7,"eval":8,"default":9,"__proto__":{"p":1},"\\ud800":"lone"}'
  for(const minify of [false,true]){
    const {code,warnings}=transformSync(input,{...options,minify})
    assert.equal(warnings.length,1)
    assert.match(code,/var x_y2\s*=/)
    assert.match(code,/var icons_default3\s*=/)
    const ns=await load(code)
    assert.equal(ns['x-y'],ns.default['x-y'])
    assert.deepEqual(ns['x-y'],{ok:true})
    assert.equal(ns.x_y,2)
    assert.equal(ns.icons_default,3)
    assert.equal(ns.icons_default2,4)
    assert.equal(ns.class,5)
    assert.equal(ns.await,6)
    assert.equal(ns.arguments,7)
    assert.equal(ns.eval,8)
    assert.equal(ns.default.default,9)
    assert.equal(Object.getPrototypeOf(ns.default),Object.prototype)
    assert.equal(ns.__proto__,ns.default.__proto__)
    assert.deepEqual(ns.__proto__,{p:1})
    assert.equal(ns.default['\ud800'],'lone')
    assert.equal(Object.hasOwn(ns,'\ud800'),false)
  }
})

test('older targets omit string aliases and still expose identifier names',async()=>{
  const {code}=transformSync('{"a-b":1,"class":2}',{...options,target:'es2018'})
  const ns=await load(code)
  assert.equal(Object.hasOwn(ns,'a-b'),false)
  assert.equal(ns.default['a-b'],1)
  assert.equal(ns.class,2)
  assert.throws(()=>transformSync('{"a-b":1,}',options),SyntaxError)
})

test('escaped names, Unicode and duplicate diagnostics survive the module header',async()=>{
  const input='{"π":0,"\\u03c0":{"a":1},"":2,"x\\ny":3,"</script>":4,"\\ud83d\\ude80":5}'
  for(const charset of ['ascii','utf8']){
    const {code,warnings}=transformSync(input,{...options,sourcefile:'theme/icons-pack.json',charset})
    assert.match(code,/var icons_pack_default = /)
    assert.doesNotMatch(code,/<\/script>/i)
    if(charset==='ascii') assert.doesNotMatch(code,/[^\x00-\x7f]/)
    assert.equal(warnings.length,1)
    const {file,column,length}=warnings[0].location
    assert.deepEqual([file,column,length],['theme/icons-pack.json',8,8])
    const ns=await load(code)
    assert.equal(ns.π,ns.default.π)
    assert.deepEqual(ns.π,{a:1})
    assert.equal(ns[''],2)
    assert.equal(ns['x\ny'],3)
    assert.equal(ns['</script>'],4)
    assert.equal(ns['🚀'],5)
  }
})
