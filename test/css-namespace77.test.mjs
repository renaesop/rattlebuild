import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'

test('CSS extension search skips script loaders but reports unknown stylesheet extensions',()=>{
  const files={'main.css':'@import "./base";','base.js':'throw 1','base.sass':'p { color:red }','base.css':'q { color:blue }'}
  const options={files,entryPoints:['main.css'],resolveExtensions:['.js','.sass','.css'],bundle:true,write:false}
  assert.throws(()=>buildSync(options),error=>{
    assert.deepEqual(error.errors.map(m=>[m.text,m.location.file,m.location.column]),[
      ['No loader is configured for ".sass" files: base.sass','main.css',8]
    ])
    return true
  })
  assert.match(buildSync({...options,loader:{'.sass':'css'}}).outputFiles[0].text,/color: red/)
  assert.match(buildSync({...options,loader:{'.sass':'text'}}).outputFiles[0].text,/color: blue/)
})

test('plain stylesheets have a shared empty default object and no named class bindings',()=>{
  const files={'a.css':'.button{color:red}',
    'main.js':'import * as a from "./a.css"; import * as b from "./a.css"; a.default.button = 12; console.log(a.button,b.default.button,a.default===b.default)'}
  const options={entryPoints:['main.js'],files,bundle:true,write:false,outdir:'out'}
  for(const minify of [false,true]){
    const {outputFiles,warnings}=buildSync({...options,minify})
    assert.deepEqual(warnings.map(m=>m.text),['Import "button" will always be undefined because there is no matching export in "a.css"'])
    const values=[]
    Function('console',outputFiles.find(f=>f.path.endsWith('.js')).text)({log(...args){values.push(args)}})
    assert.deepEqual(values,[[undefined,12,true]])
    assert.match(outputFiles.find(f=>f.path.endsWith('.css')).text,/\.button/)
  }
})

test('static stylesheet default and CommonJS value share one object regardless of request order',()=>{
  for(const imports of [
    'import a from "./x.css"; const b=require("./x.css");',
    'const b=require("./x.css"); import a from "./x.css";'
  ]){
    const files={'x.css':'body{}','main.js':imports+'a.count=3; console.log(a===b,b.count)'}
    const {outputFiles}=buildSync({files,entryPoints:['main.js'],bundle:true,outdir:'out',write:false})
    const values=[]
    Function('console',outputFiles.find(f=>f.path.endsWith('.js')).text)({log(...args){values.push(args)}})
    assert.deepEqual(values,[[true,3]])
  }
})
