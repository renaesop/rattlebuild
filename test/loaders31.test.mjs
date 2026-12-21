import test from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

test('standalone data URLs distinguish strings from raw binary and use the JS string printer',()=>{
  const code=(s,o={})=>transformSync(s,{loader:'dataurl',...o}).code
  assert.equal(code('ýþÿ'),'module.exports = "data:text/plain;charset=utf-8,\\xFD\\xFE\\xFF";\n')
  assert.equal(code(new Uint8Array([253,254,255])),'module.exports = "data:text/plain;charset=utf-8;base64,/f7/";\n')
  assert.equal(code('ýþÿ',{charset:'utf8'}),'module.exports = "data:text/plain;charset=utf-8,ýþÿ";\n')
  assert.equal(code('</script>',{minify:true}),'module.exports="data:text/plain;charset=utf-8,<\\/script>";\n')
  assert.equal(code('\0\x01\x02'),'module.exports = "data:application/octet-stream,%00%01%02";\n')
  assert.equal(code('a#%20',{format:'esm'}),'var stdin_default = "data:text/plain;charset=utf-8,a%23%2520";\nexport {\n  stdin_default as default\n};\n')
  assert.throws(()=>code('abc',{charset:'invalid'}),/charset/)
})

test('minifying TypeScript imports drops unused names without dropping module evaluation',()=>{
  const source='import type {X} from "ghost";import {T} from "dep";let value:T'
  for(const compilerOptions of [{verbatimModuleSyntax:true},{preserveValueImports:true}]){
    const opts={loader:'ts',tsconfigRaw:{compilerOptions}}
    assert.equal(transformSync(source,{...opts,minifyIdentifiers:true}).code,'import "dep";\nlet value;\n')
    assert.equal(transformSync(source,{...opts,minifyIdentifiers:false}).code,'import { T } from "dep";\nlet value;\n')
    assert.equal(transformSync('import {T} from "dep";f(T)',{...opts,minifyIdentifiers:true}).code,
      'import { T } from "dep";\nf(T);\n')
    const files={'a.ts':source,'node_modules/dep/index.js':'record(7)'}
    const code=buildSync({files,entryPoints:['a.ts'],bundle:true,write:false,minifyIdentifiers:true,tsconfigRaw:{compilerOptions},format:'iife'}).outputFiles[0].text
    const events=[]
    Function('record',code)(x=>events.push(x))
    assert.deepEqual(events,[7])
  }
})
