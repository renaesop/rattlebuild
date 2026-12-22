import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

function compile(main,files,loader={}) {
  return buildSync({entryPoints:['main.css'],bundle:true,write:false,loader,files:{'main.css':main,...files}})
}

test('stylesheet requests report every invalid loader before generating output',()=>{
  const source='@import "./x.js";\n@import "./a.json";\na{mask:url(./x.js);background:url(./t.css)}'
  assert.throws(()=>compile(source,{'x.js':'export default 1','a.json':'null','t.css':'p{color:red}'}),err=>{
    assert.deepEqual(err.errors.map(m=>[m.location?.file,m.location?.line,m.text]),[
      ['main.css',1,'Cannot import "x.js" into a CSS file'],
      ['main.css',2,'Cannot import "a.json" into a CSS file'],
      ['main.css',3,'Cannot use "x.js" as a URL'],
      ['main.css',3,'Cannot use "t.css" as a URL'],
    ])
    assert.deepEqual(err.errors[0].notes,[{location:null,text:'An "@import" rule can only be used to import another CSS file and "x.js" is not a CSS file (it was loaded with the "js" loader).'}])
    assert.deepEqual(err.errors[2].notes,[{location:null,text:'You can\'t use a "url()" token to reference the file "x.js" because it was loaded with the "js" loader, which doesn\'t provide a URL to embed in the resulting CSS.'}])
    assert.match(err.errors[3].notes[0].text,/reference a CSS file/)
    return true
  })
})

test('composes distinguishes a non-stylesheet from a missing or global class',()=>{
  const loader={'.css':'local-css','.txt':'text','.plain':'css'}
  assert.throws(()=>compile('.a{composes:b from "./file.txt"}',{'file.txt':'.b{}'},loader),err=>{
    assert.equal(err.errors[0].text,'Cannot use "composes" with "file.txt"')
    assert.equal(err.errors[0].notes[0].text,'You can only use "composes" with CSS files and "file.txt" is not a CSS file (it was loaded with the "text" loader).')
    return true
  })
  assert.throws(()=>compile('.a{composes:b c from "./x.plain"}',{'x.plain':'/* head */\n  .b{color:red}'},loader),err=>{
    assert.deepEqual(err.errors.map(m=>m.text),['Cannot use global name "b" with "composes"','The name "c" never appears in "x.plain"'])
    const [definition,hint]=err.errors[0].notes
    assert.deepEqual([definition.text,definition.location.file,definition.location.line,definition.location.column],
      ['The global name "b" is defined here:','x.plain',2,3])
    assert.equal(hint.text,'Use the "local-css" loader for "x.plain" to enable local names.')
    return true
  })
})

test('empty sheets, external URLs, and embed-capable loaders remain valid',()=>{
  const result=compile('@import "./blank.zz";@import "https://cdn.example/base.css";a{mask:url(./x.txt)}',
    {'blank.zz':'ignored','x.txt':'OK'},{'.zz':'empty','.txt':'text'})
  assert.deepEqual(result.warnings,[])
  assert.match(result.outputFiles[0].text,/data:text\/plain;base64,T0s=/)
})

test('CSS module errors point to the original selectors before class renaming',()=>{
  const loader={'.css':'local-css','.txt':'text'}
  const source='.a{composes:b from "./file.txt"}'
  assert.throws(()=>compile(source,{'file.txt':'x'},loader),err=>{
    const {column,length,lineText}=err.errors[0].location
    assert.deepEqual([column,length,lineText],[19,12,source])
    return true
  })
  const mask='.a{mask:url(./x.js)}'
  assert.throws(()=>compile(mask,{'x.js':'export default 1'},loader),err=>{
    const {column,length,lineText}=err.errors[0].location
    assert.deepEqual([column,length,lineText],[8,11,mask])
    return true
  })
})
