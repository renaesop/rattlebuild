import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function bundle(sheet,extra={}) {
  return buildSync({entryPoints:['main.css'],files:{'main.css':'@import "./sub.css";','sub.css':sheet,
    'base.css':'p{color:red}'},bundle:true,write:false,minifyWhitespace:true,...extra})
}

test('a quoted URL missing only the closing parenthesis still imports its sheet at EOF',()=>{
  const result=bundle('@import url("./base.css"')
  assert.equal(result.outputFiles[0].text,'p{color:red}')
  assert.deepEqual(result.warnings.map(w=>[w.id,w.text,w.location.file,w.location.column,w.location.length]),[
    ['css-syntax-error','Expected ")" to go with "("','sub.css',24,0],
  ])
  const note=result.warnings[0].notes[0]
  assert.deepEqual([note.text,note.location.column,note.location.length],['The unbalanced "(" is here:',11,1])
})

test('EOF recovery keeps an external URL and emits both diagnostics for a bare URL token',()=>{
  const source='@import url(https://cdn.example/theme.css\n'
  const result=bundle(source)
  assert.equal(result.outputFiles[0].text,'@import"https://cdn.example/theme.css";')
  assert.deepEqual(result.warnings.map(w=>[w.text,w.location.line,w.location.column]),[
    ['Expected ")" to end URL token',2,0],['Expected ";" but found end of file',2,0],
  ])
  assert.deepEqual(bundle(source,{logOverride:{'css-syntax-error':'silent'}}).warnings,[])
  assert.throws(()=>bundle(source,{logOverride:{'css-syntax-error':'error'}}),err=>err.errors.length===2)
})

test('a complete request missing the semicolon is diagnosed once while extra tokens remain invalid',()=>{
  const result=bundle('@import url("./base.css")')
  assert.equal(result.outputFiles[0].text,'p{color:red}')
  assert.deepEqual(result.warnings.map(w=>w.text),['Expected ";" but found end of file'])
  const invalid=bundle('@import url("./base.css" extra')
  assert.doesNotMatch(invalid.outputFiles[0].text,/p\{color:red\}/)
  assert.equal(invalid.warnings[0].text,'Expected URL token but found "url("')
})
