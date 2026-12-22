import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

const manifest='node_modules/kit/package.json'
function build(source,json,files={},opts={}) {
  return buildSync({files:{'main.js':source,[manifest]:json,...files},
    bundle:true,write:false,entryPoints:['main.js'],...opts})
}
function failure(...args) {
  let error
  try {build(...args)}catch(e){error=e}
  assert.equal(error?.errors.length,1)
  return error
}

test('failed exports point to the selected token, including UTF-8 and repeated values',()=>{
  const json='{"other":"./missing.js",\n"exports":{"tag":"./missing.js","default":"./missing.js"}}'
  const e=failure('import "kit"',json)
  assert.equal(e.errors[0].text,'Could not resolve "kit"')
  const note=e.errors[0].notes[0]
  assert.equal(note.text,'The module "./missing.js" was not found on the file system:')
  assert.deepEqual(note.location,{file:manifest,namespace:'file',line:2,column:42,length:14,
    lineText:'"exports":{"tag":"./missing.js","default":"./missing.js"}}',suggestion:''})
  const unicode=failure('import "kit/a"','{"x":"☁","exports":{"./a":"./b"}}')
  assert.equal(unicode.errors[0].notes[0].location.column,28)
})

test('conditions and skipped entry fields describe the current resolution policy',()=>{
  const e=failure('import "kit"','{"exports":{".":{"require":"./lib.js"}}}')
  const notes=e.errors[0].notes
  assert.equal(notes[0].text,'The path "." is not currently exported by package "kit":')
  assert.equal(notes[1].text,'None of the conditions in the package definition ("require") match any of the currently active conditions ("browser", "default", "import", "module"):')
  assert.equal(notes[0].location.column,11)
  assert.equal(notes[1].location.column,16)
  assert.equal(notes[2].text,'Consider using a "require()" call to import this file, which will work because the "require" condition is supported by this package:')
  assert.equal(notes[2].location.file,'main.js')
  const config='{"main":"./missing.js"}'
  const custom=failure('import "kit"',config,{},{mainFields:['first','second']})
  assert.equal(custom.errors[0].notes[0].text,'The "main" field here was ignored because the list of main fields to use is currently set to ["first", "second"].')
  assert.equal(custom.errors[0].notes[0].location.column,1)
  assert.equal(failure('import "kit"',config,{},{platform:'neutral'}).errors[0].notes[0].text,
    'The "main" field here was ignored. Main fields must be configured explicitly when using the "neutral" platform.')
  assert.ok(!failure('import "kit"',config).errors[0].notes.some(n=>n.text.includes('was ignored')))
})

test('invalid export targets do not probe decoded private paths or follow fallbacks',()=>{
  for(const [target,text] of [
    ['./%2F','The module specifier "./%2F" is invalid:'],
    ['../other','The package target "../other" is invalid because it doesn\'t start with "./":'],
    ['./node_modules/private','The package target "./node_modules/private" is invalid because it contains invalid segment "node_modules":'],
  ]) {
    const reads=[]
    const e=failure('import "kit"','{"exports":"'+target+'"}',{},{readFile(path){reads.push(path)}})
    assert.equal(e.errors[0].notes[0].text,text)
    assert.ok(!reads.some(x=>x.includes('private')||x.includes('other')))
  }
  const alt=failure('import "kit"','{"exports":["./missing.js","./other.js"]}',{'node_modules/kit/other.js':'ok()'})
  assert.equal(alt.errors[0].notes[0].text,'The module "./missing.js" was not found on the file system:')
})

test('malformed and missing imports distinguish remapping failures from ignored maps',()=>{
  const missing=failure('import "#entry"','{}',{'package.json':'{"imports":{"#entry":"missing"}}'})
  assert.equal(missing.errors[0].notes[0].text,'The remapped path "missing" could not be resolved:')
  assert.equal(missing.errors[0].notes[0].location.file,'package.json')
  const bad=failure('import "#"','{}',{'package.json':'{"imports":{}}'})
  assert.equal(bad.errors[0].notes[0].text,'This "imports" map was ignored because the module specifier "#" is invalid:')
  const invalid=failure('import "kit"','{"exports":{".":false}}')
  assert.equal(invalid.errors[0].notes[0].text,'The package configuration has an invalid value here:')
  assert.equal(invalid.warnings[0].text,'This value must be a string, an object, an array, or null')
  assert.equal(invalid.warnings[0].location.length,5)
  assert.equal(failure('import "kit"','{"exports":{".":false}}',{},{logOverride:{'package.json':'silent'}}).warnings.length,0)
})

test('fallback lookups, optional requires and package map recursion see real resolution results only',()=>{
  const files={'node_modules/kit/ok.js':'console.log(10)'}
  const code=build('import "kit?version"','{"exports":"./ok.js"}',files).outputFiles[0].text
  assert.match(code,/console\.log\(10\)/)
  const optional=build('try { require("kit") } catch {}','{"exports":{".":null}}',{}, {format:'cjs'})
  assert.equal(optional.errors.length,0)
  const remap=failure('import "#test"','{"exports":{".":null}}',{'package.json':'{"imports":{"#test":"kit"}}'})
  assert.equal(remap.errors[0].notes[0].text,'The remapped path "kit" could not be resolved:')
})

test('extension advice is based only on supplied file names, without extra readFile calls',()=>{
  const json='{"exports":{"./*":"./lib/*"}}'
  const reads=[]
  const e=failure('import "kit/one"',json,{'node_modules/kit/lib/one.js':''},{readFile(path){reads.push(path)}})
  assert.equal(e.errors[0].notes[0].text,'The module "./lib/one" was not found on the file system:')
  assert.equal(e.errors[0].notes[1].text,'Import from "kit/one.js" to get the file "node_modules/kit/lib/one.js":')
  assert.equal(e.errors[0].notes[1].location.file,'main.js')
  assert.ok(!reads.some(x=>x.includes('lib/one.')))
})

test('reverse lookup respects wildcard priority, explicit blocks and active conditions',()=>{
  const files={'node_modules/kit/src/page.js':'run()'}
  const json='{"exports":{"./view/*":{"import":"./src/*.js","require":"./cjs/*.js"}}}'
  const error=failure('import "kit/src/page"',json,files).errors[0]
  assert.equal(error.notes[1].text,'The file "./src/page.js" is exported at path "./view/page":')
  assert.equal(error.notes[2].text,'Import from "kit/view/page" to get the file "node_modules/kit/src/page.js":')
  assert.ok(!failure('require("kit/src/page")',json,files).errors[0].notes.some(n=>n.text.startsWith('Import from')))
  const blocked='{"exports":{"./view/*":"./src/*.js","./view/page":null}}'
  assert.ok(!failure('import "kit/src/page"',blocked,files).errors[0].notes.some(n=>n.text.startsWith('Import from')))
  const conditional='{"exports":{"./view/page":{"browser":null,"default":"./src/page.js"}}}'
  assert.equal(failure('import "kit/view/page"',conditional,files).errors[0].notes[0].text,
    'The path "./view/page" cannot be imported from package "kit" because it was explicitly disabled by the package author here:')
})

test('a declaration file in type suggests the types key at the manifest',()=>{
  const result=build('console.log(1)','{}',{'package.json':'{"type":"./index.d.ts"}'})
  assert.equal(result.warnings.length,1)
  const message=result.warnings[0]
  assert.equal(message.id,'package.json')
  assert.equal(message.notes[0].location.suggestion,'"types"')
  assert.equal(message.notes[0].location.column,1)
})
