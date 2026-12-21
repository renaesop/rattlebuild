import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,transform,transformSync} from '../index.mjs'

test('missing semicolons supply an insertion suggestion for both public APIs',async()=>{
  for (const task of [
    () => transform('x y'),
    () => build({stdin:{contents:'x y'},write:false,logLevel:'silent'}),
  ]) await assert.rejects(task(),error=>{
    assert.deepEqual(error.warnings,[])
    assert.deepEqual(error.errors,[{
      id:'',pluginName:'',text:'Expected ";" but found "y"',notes:[],detail:undefined,
      location:{file:'<stdin>',namespace:'',line:1,column:2,length:1,lineText:'x y',suggestion:';'},
    }])
    return true
  })
})

test('a missing semicolon points to the unexpected token in original UTF-8 bytes',()=>{
  for (const [source,line,column,length,lineText,token] of [
    ['first()\r\nπ 𠀀',2,3,4,'π 𠀀','𠀀'],
    ['first()\u2028throw 1 23',2,8,2,'throw 1 23','23'],
    ['\\u0078 abc',1,7,3,'\\u0078 abc','abc'],
    ['const n = 1 extra',1,12,5,'const n = 1 extra','extra'],
  ]) assert.throws(()=>transformSync(source,{sourcefile:'input.js',minify:true}),error=>{
    assert.equal(error.message,'Expected ";" but found "' + token + '"')
    assert.deepEqual(error.errors[0].location,{file:'input.js',namespace:'',line,column,length,lineText,suggestion:';'})
    return true
  })
})

test('ASI still accepts line terminators, closing braces and end of input',()=>{
  assert.equal(transformSync('x\ny').code,'x;\ny;\n')
  assert.equal(transformSync('x/*\n*/y').code,'x;\ny;\n')
  assert.equal(transformSync('function f(){return 42}').code,'function f() {\n  return 42;\n}\n')
})
