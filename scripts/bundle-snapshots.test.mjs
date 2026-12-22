import { test } from 'node:test'
import assert from 'node:assert/strict'
import {snapshotOptions, compareBundle} from './bundle-snapshots.mjs'
import {buildSync,printBundle} from '../index.mjs'

const fixture={
  ID:'internal/bundler_tests/bundler_default_test.go/TestDemo',
  Suite:'default', Name:'TestDemo', Helper:'expectBundled',
  Files:{'/src/demo.js':'console.log(42)'}, EntryPaths:['/src/demo.js'],
  Options:{Mode:'config.ModeBundle',AbsOutputFile:'/out.js'},
  Expected:'---------- /out.js ----------\n// src/demo.js\nconsole.log(42);\n',
  ExpectedScanLog:'',ExpectedCompileLog:'', AbsWorkingDir:'',
}

test('Unix snapshots use the pinned internal defaults and stay entirely virtual',()=>{
  const o=snapshotOptions(fixture)
  assert.deepEqual(o.entryPoints,['/src/demo.js'])
  assert.deepEqual(o.files,{'/src/demo.js':'console.log(42)'})
  assert.equal(o.absWorkingDir,'/')
  assert.equal(o.bundle,true)
  assert.equal(o.format,'esm')
  assert.equal(o.treeShaking,true)
  assert.equal(o.write,false)
  assert.equal(o.platform,'browser')
  assert.deepEqual(o.resolveExtensions,['.tsx','.ts','.jsx','.js','.css','.json'])
  assert.equal(o.outfile,'/out.js')
  assert.equal(o.outdir,undefined)
  assert.equal(compareBundle(fixture,buildSync),undefined)
  assert.equal(compareBundle({...fixture,Expected:'---------- /out.js ----------\nconsole.log(42);\n'},buildSync),'Output differs')
})

test('Unix snapshots preserve conversions, base paths, explicit loader maps and minification flags',()=>{
  const o=snapshotOptions({...fixture,AbsWorkingDir:'/src',Files:{'/src/a.txt':'a'},EntryPaths:['/src/a.txt'],Options:{
    Mode:'config.ModeConvertFormat', OutputFormat:'config.FormatIIFE',Platform:'config.PlatformNeutral',
    ExtensionToLoader:{'.txt':'config.LoaderText','.gif':'config.LoaderDataURL'},
    ExtensionOrder:['.txt','.js'],AbsOutputBase:'/src',PublicPath:'/static/',
    MinifySyntax:true,MinifyWhitespace:false,TreeShaking:false,
  }})
  assert.equal(o.bundle,false)
  assert.equal(o.format,'iife')
  assert.equal(o.treeShaking,true)
  assert.equal(o.absWorkingDir,'/src')
  assert.equal(o.outdir,'/src')
  assert.equal(o.outbase,'/src')
  assert.equal(o.publicPath,'/static/')
  assert.equal(o.platform,'neutral')
  assert.deepEqual(o.loader,{'.txt':'text','.gif':'dataurl'})
  assert.deepEqual(o.resolveExtensions,['.txt','.js'])
  assert.equal(o.minifySyntax,true)
  assert.equal(o.minifyWhitespace,false)
  const pass=snapshotOptions({...fixture,Options:{}})
  assert.equal(pass.bundle,false)
  assert.equal(pass.format,undefined)
  assert.equal(pass.treeShaking,false)
})

test('exact order, paths, bytes, whitespace and both diagnostic streams are mandatory',()=>{
  const input={...fixture,Expected:'---------- /a.js ----------\nA\n\n---------- /b.css ----------\nB\n'}
  const a={path:'/a.js',contents:Buffer.from('A\n')},b={path:'/b.css',contents:Buffer.from('B\n')}
  const run=changes=>compareBundle(input,()=>({errors:[],warnings:[],outputFiles:[a,b],...changes}))
  assert.equal(run({}),undefined)
  for(const outputFiles of [[b,a],[a],[a,b,b],[a,{...b,path:'/c.css'}],[a,{...b,contents:Buffer.from('B')}],
    [a,{...b,contents:Buffer.from('B\r\n')}],[a,{...b,contents:Buffer.from('\uFEFFB\n')}]]){
    assert.equal(run({outputFiles}),'Output differs')
  }
  assert.equal(run({warnings:[{text:'warning'}]}),'Diagnostic log differs')
  assert.equal(run({errors:[{text:'error'}]}),'Diagnostic log differs')
  assert.equal(compareBundle(input,()=>{throw new Error('private detail')}),'Build failed')
})

test('non-UTF8 file bytes stay intact and are compared without text conversion',()=>{
  const input={...fixture,Files:{'/p.bin':{Base64:'/wCA'}},EntryPaths:['/p.bin'],Options:{
    Mode:'config.ModeBundle',ExtensionToLoader:{'.bin':'config.LoaderCopy'},AbsOutputFile:'/p.bin'},
    Expected:{Base64:'LS0tLS0tLS0tLSAvcC5iaW4gLS0tLS0tLS0tLQr/AIA='}}
  assert.deepEqual([...snapshotOptions(input).files['/p.bin']],[255,0,128])
  assert.equal(compareBundle(input,()=>({errors:[],warnings:[],outputFiles:[
    {path:'/p.bin',contents:new Uint8Array([255,0,128])}]})),undefined)
  assert.equal(compareBundle(input,()=>({errors:[],warnings:[],outputFiles:[
    {path:'/p.bin',contents:new Uint8Array([254,0,128])}]})),'Output differs')
  assert.throws(()=>snapshotOptions({...input,Expected:{Base64:'%bad'}}))
  assert.throws(()=>snapshotOptions({...input,Files:{'/p.bin':{Base64:'/wC!A'}}}))
})

test('unmapped settings or a missing fixture cannot silently use compiler defaults',()=>{
  for(const changes of [
    {Helper:'expectBundledWindows'}, {Files:undefined}, {Expected:null}, {EntryPaths:[]},
    {ExpectedScanLog:'bad\n'},{ExpectedCompileLog:'bad\n'},
    {Options:{Mode:'config.NotKnown'}},{Options:{MinifySyntax:'true'}},
    {Options:{ExtensionToLoader:{'.js':'config.LoaderUnknown'}}},
    {Options:{ExtensionToLoader:{'.txt':'config.LoaderText'}}},
    {Options:{Write:true}},{Options:{OutputFormat:'config.Custom'}},
  ]) assert.throws(()=>snapshotOptions({...fixture,...changes}))
})

test('internal snapshots omit only runtime definitions, retaining the exact factory and call',()=>{
  const input={...fixture,Files:{'/src/demo.js':'send(require("./m"))','/src/m.js':'exports.n=1'},
    Expected:'---------- /out.js ----------\n// src/m.js\nvar require_m = __commonJS({\n  "src/m.js"(exports) {\n    exports.n = 1;\n  }\n});\n\n// src/demo.js\nsend(require_m());\n'}
  assert.equal(compareBundle(input,printBundle),undefined)
  assert.equal(compareBundle(input,buildSync),'Output differs')
  assert.equal(compareBundle({...input,Expected:input.Expected.replace('require_m()', 'require_m')},printBundle),'Output differs')
  assert.equal(compareBundle({...input,Expected:input.Expected.replace('exports.n = 1','exports.n = 2')},printBundle),'Output differs')
})

test('translate literal build flags without conflating package and file rules or omission and empty lists',()=>{
  const options={...fixture.Options,MainFields:[],Conditions:['custom'],TSConfigPath:'/config.json',KeepNames:true,
    InjectPaths:['/shim.js'],ExternalPackages:true,CodeSplitting:true,UnsupportedJSFeatures:'es2019'}
  const o=snapshotOptions({...fixture,Options:options})
  assert.deepEqual(o.mainFields,[])
  assert.deepEqual(o.conditions,['custom'])
  assert.equal(o.tsconfig,'/config.json')
  assert.equal(o.target,'es2019')
  assert.equal(o.packages,'external')
  assert.equal(o.splitting,true)
  assert.equal(o.keepNames,true)
  assert.deepEqual(o.inject,['/shim.js'])
  const mask=snapshotOptions({...fixture,Options:{OutputFormat:'config.FormatIIFE',GlobalName:['lib','version'],
    UnsupportedJSFeatures:['class-field','import-meta']}})
  assert.equal(mask.mainFields,undefined)
  assert.equal(mask.globalName,'lib.version')
  assert.deepEqual(mask.supported,{'class-field':false,'import-meta':false})
  for(const bad of [{CodeSplitting:1},{MainFields:'main'},{Undefined:true},{GlobalName:['lib.name']},
    {UnsupportedJSFeatures:'es2000'},{UnsupportedJSFeatures:['not-a-feature']},
    {ExternalSettings:{Unknown:{}}},{ExternalSettings:{PreResolve:{Exact:'lib'}}},
    {ExternalSettings:{PostResolve:{Patterns:[{Suffix:false}]}}}])
    assert.throws(()=>snapshotOptions({...fixture,Options:bad}))
})

test('the Unix comparison passes external rules without inferring package subpaths',()=>{
  const row={...fixture,Files:{'/src/demo.js':'import "./x.js";import "lib"'},
    Options:{...fixture.Options,ExternalSettings:{PreResolve:{Exact:['lib']},PostResolve:{Exact:['/src/x.js']}}},
    Expected:'---------- /out.js ----------\n// src/demo.js\nimport "./src/x.js";\nimport "lib";\n'}
  assert.equal(compareBundle(row,printBundle),undefined)
  assert.equal(compareBundle({...row,Files:{'/src/demo.js':'import "lib/nested"'}},printBundle),'Build failed')
})

test('fatal diagnostics must match the exact phase, notes, file and ordered text',()=>{
  const input={...fixture,Expected:null,ExpectedScanLog:'app.js: WARNING: first\n',
    ExpectedCompileLog:'ERROR: global\nentry.js: ERROR: missing\nlib.js: NOTE: declared here\nentry.js: WARNING: undefined\n'}
  const loc=(file,column=0)=>({file,line:1,column})
  const message=(text,file,column)=>({text,location:file?loc(file,column):null,notes:[]})
  const warnings=[message('first','app.js'),message('undefined','entry.js',1)]
  const errors=[{...message('missing','entry.js'),notes:[message('declared here','lib.js')]},message('global')]
  const run=(extra={},row=input)=>compareBundle(row,()=>{throw Object.assign(new Error('failure'),{
    errors,warnings,scanWarningCount:1,...extra,
  })})
  assert.equal(run(),undefined)
  assert.ok(run({scanWarningCount:null}))
  assert.ok(run({scanWarningCount:0}))
  assert.ok(run({errors:[{...errors[0],notes:[]},errors[1]]}))
  assert.ok(run({warnings:[warnings[0],message('undefined','other.js')]}))
  assert.ok(run({errors:[]}))
  assert.ok(run({scanWarningCount:undefined}))
  assert.ok(compareBundle(input,()=>{throw new Error(input.ExpectedCompileLog)}))
  assert.throws(()=>snapshotOptions({...input,Expected:'ignored'}))
  assert.throws(()=>snapshotOptions({...input,ExpectedScanLog:'ERROR: a\n'}))
  const scan={...fixture,Expected:null,ExpectedScanLog:'ERROR: global\n'}
  assert.equal(run({errors:[errors[1]],warnings:[],scanWarningCount:null},scan),undefined)
  assert.ok(run({errors:[errors[1]],warnings:[],scanWarningCount:0},scan))
})

test('a warning never bypasses output comparison and the phase boundary is mandatory',()=>{
  const input={...fixture,ExpectedScanLog:'app.js: WARNING: scanned\n',ExpectedCompileLog:'WARNING: linked\n'}
  const outputFiles=[{path:'/out.js',contents:Buffer.from('// src/demo.js\nconsole.log(42);\n')}]
  const warnings=[{text:'scanned',location:{file:'app.js',line:1,column:0},notes:[]},{text:'linked',location:null,notes:[]}]
  const run=(extra={})=>compareBundle(input,()=>({errors:[],warnings,scanWarningCount:1,outputFiles,...extra}))
  assert.equal(run(),undefined)
  assert.equal(run({outputFiles:[]}),'Output differs')
  assert.ok(run({scanWarningCount:0}))
  assert.ok(run({scanWarningCount:2}))
  assert.ok(run({scanWarningCount:null}))
  assert.ok(run({warnings:[...warnings,{text:'extra',location:null,notes:[]}]}))
  assert.ok(run({errors:[{text:'fatal',location:null,notes:[]}]}))
  assert.throws(()=>snapshotOptions({...input,Expected:null}))
})

test('internal bundle diagnostics use the compiler phase, independent of the expected failure',()=>{
  const missing={...fixture,Files:{'/src/demo.js':'import "./missing.js"'},Expected:null,
    ExpectedScanLog:'src/demo.js: ERROR: Could not resolve "./missing.js"\n'}
  assert.equal(compareBundle(missing,printBundle),undefined)
  assert.ok(compareBundle({...missing,ExpectedScanLog:'',ExpectedCompileLog:missing.ExpectedScanLog},printBundle))
  const linked={...fixture,Files:{'/src/demo.js':'import {bad} from "./dep.js";use(bad)','/src/dep.js':'export const ok=1'},
    Expected:null,ExpectedCompileLog:'src/demo.js: ERROR: No matching export in "src/dep.js" for import "bad"\n'}
  assert.equal(compareBundle(linked,printBundle),undefined)
  assert.ok(compareBundle({...linked,ExpectedScanLog:linked.ExpectedCompileLog,ExpectedCompileLog:''},printBundle))
})
