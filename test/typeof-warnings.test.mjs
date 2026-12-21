import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync} from '../index.mjs'

test('typeof null comparison has a source range and a note without a location',()=>{
  const source='typeof x == "null"'
  assert.deepEqual(transformSync(source).warnings,[{
    id:'impossible-typeof',pluginName:'',detail:undefined,
    text:'The "typeof" operator will never evaluate to "null"',
    location:{file:'<stdin>',namespace:'',line:1,column:12,length:6,lineText:source,suggestion:''},
    notes:[{location:null,text:'The expression "typeof x" actually evaluates to "object" in JavaScript, not "null". You need to use "x === null" to test for null.'}],
  }])
})

test('typeof diagnostics compare complete expressions in both orders and decode the literal',()=>{
  const source='("array") !== (typeof foo.bar());\n typeof π != "\\x6eull"; typeof y === "Number"'
  const warnings=transformSync(source,{sourcefile:'types.js'}).warnings
  assert.deepEqual(warnings.map(w=>[w.text,w.location.line,w.location.column,w.location.length,w.notes.length]),[
    ['The "typeof" operator will never evaluate to "array"',1,1,7,0],
    ['The "typeof" operator will never evaluate to "null"',2,14,9,1],
    ['The "typeof" operator will never evaluate to "Number"',2,38,8,0],
  ])
})

test('valid typeof results, compatibility strings, larger expressions and properties are ignored',()=>{
  for(const value of ['undefined','object','boolean','number','bigint','string','symbol','function','unknown']) {
    assert.deepEqual(transformSync('typeof x === "'+value+'"').warnings,[])
  }
  const source='typeof x+"!" === "number!"; typeof x == "ob"+name; obj.typeof==="array"; !typeof x=="null"; typeof x < "u"; typeof x === null;'
  assert.deepEqual(transformSync(source).warnings,[])
})

test('switch checks only literal cases directly inside a typeof switch',()=>{
  const source='switch (typeof x) {case "boolean": switch(y){case "inner":break} case "array": break; case "a"+b: break}'
  assert.deepEqual(transformSync(source).warnings.map(w=>w.text),['The "typeof" operator will never evaluate to "array"'])
})

test('impossible-typeof warnings can be silenced or promoted to errors',()=>{
  const source='typeof x === "array"'
  assert.deepEqual(transformSync(source,{logOverride:{'impossible-typeof':'silent'}}).warnings,[])
  assert.throws(()=>transformSync(source,{logOverride:{'impossible-typeof':'error'}}),
    error=>error.errors[0].id==='impossible-typeof')
})
