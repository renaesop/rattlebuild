import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('minified local function declarations honor keepNames even with an explicit .name read',()=>{
  const src='return (()=>{function calculateValue(x){return x?calculateValue(x-1):7} return [calculateValue.name, calculateValue(3)]})()'
  for(const keepNames of [true,false]) for(const options of [{minify:true},{minifyIdentifiers:true}]){
    const {code}=transformSync(src,{keepNames,...options})
    const [name,result]=Function(code)()
    assert.equal(result,7)
    if(keepNames)assert.equal(name,'calculateValue')
    else assert.match(name,/^[a-zA-Z$_]$/)
  }
})
