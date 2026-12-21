import {test} from 'node:test'
import assert from 'node:assert/strict'
import {printJSON,transformSync} from '../index.mjs'

test('JSON expressions are standalone JS with compact, unambiguous syntax',async()=>{
  for(const [source,code] of [
    [' { "x": [true, null, false, -0, 1.5e1], "weird key": {} } ','({x:[true,null,false,-0,15],"weird key":{}})'],
    ['{"\\u0061":1,"nested":{"$ok":2}}','({a:1,nested:{$ok:2}})'],
    ['[-0,123e20,123e-20,1.00]','[-0,123e20,123e-20,1]'],
    ['"\\uD800"','"\\uD800"'],
    ['"\\uDC00"','"\\uDC00"'],
    ['"\\uD83D\\uDE80"','"🚀"'],
    ['"\\u00001"','"\\x001"'],
    ['"\\u2028\\u2029"','"\\u2028\\u2029"'],
    ['"\\\""',"'\"'"],
    ['"\\t\\/\\n"','"\t/\\n"'],
  ])assert.deepEqual(await printJSON(source),{code,warnings:[]})
})

test('strict JSON diagnostics reject JavaScript extensions and distinguish missing values',async()=>{
  for(const [source,message] of [
    ["'wrong'",'JSON strings must use double quotes'],
    ['/*block*/{}','JSON does not support comments'],
    ['[1,//line\n2]','JSON does not support comments'],
    ['{"a":1,}','JSON does not support trailing commas'],
    ['{"a":[1,,2]}','Unexpected "," in JSON'],
    ['{bare:1}','Expected string in JSON but found "bare"'],
    ['{"a" 2}','Expected ":" in JSON but found "2"'],
    ['{} {}','Expected end of file in JSON but found "{"'],
    ['-Infinity','Unexpected "-" in JSON'],
    ['-.1','Unexpected ".1" in JSON'],
    ['-03','Unexpected "03" in JSON'],
    ['-1n','Expected number in JSON but found "1n"'],
    ['1_2','Unexpected "1_2" in JSON'],
    ['0x10','Unexpected "0x10" in JSON'],
    ['"\\u12Z4"','Syntax error "Z"'],
    ['"\\x61"','Syntax error "x"'],
    ['"abc\n"','Unterminated string literal'],
    ['"\x01"','Syntax error "\\x01"'],
    ['false true','Expected end of file in JSON but found "true"'],
    ['#!/usr/bin/env tool\n{}','Unexpected "#!/usr/bin/env tool" in JSON'],
  ]) {
    await assert.rejects(printJSON(source),{name:'SyntaxError',message})
    assert.throws(()=>transformSync(source,{loader:'json'}),{name:'SyntaxError',message})
  }
})

test('duplicate keys compare decoded UTF-16 names per object and point at the first occurrence',async()=>{
  const src='{"x":1,"child":{"x":2},\n "\\u0078":3,"x":4}'
  const {code,warnings}=await printJSON(src)
  assert.equal(code,'({x:1,child:{x:2},x:3,x:4})')
  assert.equal(warnings.length,2)
  assert.deepEqual(warnings.map(w=>[w.id,w.location.line,w.location.column,w.location.length]),[
    ['duplicate-object-key',2,1,8],['duplicate-object-key',2,12,3]
  ])
  for(const w of warnings){
    assert.equal(w.text,'Duplicate key "x" in object literal')
    assert.equal(w.notes[0].text,'The original key "x" is here:')
    assert.deepEqual([w.notes[0].location.line,w.notes[0].location.column],[1,1])
  }
  assert.equal((await printJSON('{"💡":1,"\\uD83D\\uDCA1":2}')).warnings.length,1)
  assert.equal((await printJSON('{"\\uD800":1,"\\uD801":2}')).warnings.length,0)
  assert.equal(transformSync(src,{loader:'json',logOverride:{'duplicate-object-key':'silent'}}).warnings.length,0)
})

test('escaped and duplicate prototype keys are ordinary own data properties in both outputs',async()=>{
  const input='{"__proto__":1,"\\u005f_proto__":{"x":true},"n":-0}'
  const {code,warnings}=await printJSON(input)
  assert.equal(code,'({["__proto__"]:1,["__proto__"]:{x:true},n:-0})')
  assert.equal(warnings.length,1)
  const cjs=transformSync(input,{loader:'json',format:'cjs'})
  const mod={exports:{}}
  Function('module',cjs.code)(mod)
  for(const value of [Function('return '+code)(),mod.exports]){
    assert.equal(Object.getPrototypeOf(value),Object.prototype)
    assert.equal(Object.hasOwn(value,'__proto__'),true)
    assert.equal(value.x,undefined)
    assert.deepEqual(value.__proto__,{x:true})
    assert.ok(Object.is(value.n,-0))
  }
})

test('locations use UTF-8 byte offsets and malformed input does not taint the next call',async()=>{
  await assert.rejects(printJSON('{"é": 0,}'),e=>{
    const spot=e.errors[0].location
    assert.deepEqual([spot.line,spot.column,spot.length],[1,8,1])
    return true
  })
  assert.deepEqual(await printJSON('[0]'),{code:'[0]',warnings:[]})
  await assert.rejects(printJSON('['.repeat(180)+']'.repeat(180)),SyntaxError)
})

test('duplicate diagnostics stay in source order and can be promoted to errors',async()=>{
  const src='{"z":0,"z":1,"n":{"a":2,"a":3},"z":4}'
  const {warnings}=await printJSON(src)
  assert.deepEqual(warnings.map(w=>[w.location.column,w.notes[0].location.column]),[[7,1],[24,18],[31,1]])
  assert.throws(()=>transformSync(src,{loader:'json',logOverride:{'duplicate-object-key':'error'}}),e=>{
    assert.deepEqual(e.errors.map(x=>x.id),['duplicate-object-key','duplicate-object-key','duplicate-object-key'])
    return true
  })
  const different=await printJSON('{"e\\u0301":1,"é":2}')
  assert.deepEqual(different.warnings,[])
})

test('string escapes in JSON data cannot terminate an inline script',async()=>{
  const input='["<\\/script>","<!--","</ScRiPt>"]'
  assert.equal((await printJSON(input)).code,'["<\\/script>","\\x3C!--","<\\/ScRiPt>"]')
  assert.doesNotMatch(transformSync(input,{loader:'json'}).code,/<\/script|<!--/i)
})
