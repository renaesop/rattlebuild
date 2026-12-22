import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync,transformSync} from '../index.mjs'

function build(source,files,logOverride) {
  return buildSync({entryPoints:['src/app.js'],bundle:true,write:false,format:'esm',
    files:{'src/app.js':source,...files},logOverride})
}

test('package wildcard advice inserts just the missing suffix before the closing quote',()=>{
  const files={
    'package.json':'{"imports":{"#tree/*":"./tree/*","#file":"./tree/a"}}',
    'tree/a/index.js':'',
    'node_modules/pkg/package.json':'{"exports":{"./*":"./lib/*"}}',
    'node_modules/pkg/lib/one.js':''
  }
  for(const [source,text,column,suffix] of [
    ['import "#tree/a"','Import from "/index.js" to get the file "tree/a/index.js":',15,'/index.js'],
    ['import "#tree/\\x61"','Import from "/index.js" to get the file "tree/a/index.js":',18,'/index.js'],
    ['import "pkg/one"','Import from "pkg/one.js" to get the file "node_modules/pkg/lib/one.js":',15,'.js']
  ]) {
    assert.throws(()=>build(source,files),e=>{
      const [d]=e.errors
      assert.equal(d.location.column,7)
      const hint=d.notes.find(n=>n.text.startsWith('Import from'))
      assert.equal(hint.text,text)
      assert.deepEqual(hint.location,{file:'src/app.js',namespace:'file',line:1,column,length:0,lineText:source,suggestion:suffix})
      return true
    })
  }
  assert.throws(()=>build('import "#file"',files),e=>{
    assert.equal(e.errors[0].notes[0].text,'Importing the directory "./tree/a" is forbidden by this package:')
    assert.ok(!e.errors[0].notes.some(n=>n.text.startsWith('Import from')))
    return true
  })
})

test('JSX reports only source keys at original UTF-8 offsets, including nested expressions',()=>{
  const source='console.log(<T name name />, "中", {x:0,x:2}, <T v={{y:1,y:2}} />)'
  for(const jsx of ['automatic','transform']) {
    const options={loader:'jsx',jsx}
    const {warnings}=transformSync(source,options)
    assert.deepEqual(warnings.map(d=>[d.text,d.location.column,d.notes[0].location.column]),[
      ['Duplicate "name" attribute in JSX element',20,15],
      ['Duplicate key "x" in object literal',41,37],
      ['Duplicate key "y" in object literal',58,54],
    ])
    assert.deepEqual(transformSync('let a=<T />; ({x:a,x:b}=v)',options).warnings,[])
    const member=transformSync('let a=<T />; class K{x=1;x=2}',options).warnings[0]
    assert.deepEqual([member.id,member.location.column,member.notes[0].location.column],
      ['duplicate-class-member',25,21])
    assert.throws(()=>transformSync('let a=<T />; ({__proto__:1,__proto__:2})',options),e=>{
      const [d]=e.errors
      assert.deepEqual([d.location.column,d.notes[0].location.column],[27,15])
      return true
    })
  }
})

test('manifest duplicate keys compare decoded names within each object and respect logOverride',()=>{
  const files={'package.json':'{"m":{"é":1,"\\u00e9":2},"n":{"é":3}}','src/other.js':'run()'}
  const source='import "./other"'
  const {warnings}=build(source,files)
  assert.equal(warnings.length,1)
  const [d]=warnings
  assert.deepEqual([d.id,d.text,d.location.file,d.location.column,d.location.length],
    ['duplicate-object-key','Duplicate key "é" in object literal','package.json',13,8])
  assert.deepEqual([d.notes[0].text,d.notes[0].location.column,d.notes[0].location.length],
    ['The original key "é" is here:',6,4])
  assert.deepEqual(build(source,files,{'duplicate-object-key':'silent'}).warnings,[])
  assert.throws(()=>build(source,files,{'duplicate-object-key':'error'}),/Duplicate key/)
})

test('dependencies omit duplicate warnings even with overrides and retain prototype syntax errors',()=>{
  const files={
    'node_modules/mod/package.json':'{"d":1,"d":2}',
    'node_modules/mod/index.jsx':'console.log(<T name name/>, {x:1,x:2}, class K{x=1;x=2})'
  }
  const levels={'duplicate-object-key':'error','duplicate-class-member':'error'}
  assert.deepEqual(build('import "mod"',files,levels).warnings,[])
  files['node_modules/mod/index.jsx']='console.log({__proto__:0, __proto__:1})'
  assert.throws(()=>build('import "mod"',files,levels),/Cannot specify the "__proto__" property more than once/)
})

test('a shared manifest is checked once regardless of value depth, preserving the last resolution',()=>{
  const json='{"meta":'+'['.repeat(120)+'"{}"'+']'.repeat(120)+',"imports":{"#route":"./bad.js","#route":"./ok.js"}}'
  const files={'package.json':json,'a.js':'import "#route"','b.js':'import "#route"','ok.js':'run()'}
  const result=buildSync({entryPoints:['a.js','b.js'],outdir:'out',bundle:true,write:false,files})
  assert.deepEqual(result.warnings.map(d=>d.text),['Duplicate key "#route" in object literal'])
  assert.equal(result.outputFiles.length,2)
  for(const file of result.outputFiles) assert.match(file.text,/run\(\)/)
  const opts={sourcefile:'node_modules/item/src.jsx',loader:'jsx'}
  assert.deepEqual(transformSync('use(<T a a />, {k:1,k:2})',opts).warnings,[])
})
