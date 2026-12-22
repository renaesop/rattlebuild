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

test('CSS feature masks combine with JS settings without enabling unrelated browser transforms',()=>{
  const first={UnsupportedJSFeatures:['arrow'],UnsupportedCSSFeatures:['nesting','hex-rgba']}
  assert.deepEqual(snapshotOptions({...fixture,Options:first}).supported,{arrow:false,nesting:false,'hex-rgba':false})
  const second=snapshotOptions({...fixture,Options:{...first,UnsupportedJSFeatures:'es2019'}})
  assert.equal(second.target,'es2019')
  assert.deepEqual(second.supported,{nesting:false,'hex-rgba':false})
  for(const bad of [{UnsupportedCSSFeatures:['arrow']},{UnsupportedCSSFeatures:[]},
      {UnsupportedCSSFeatures:'nesting'},{UnsupportedCSSFeatures:['unsupported']},{OriginalTargetEnv:'chrome20'},
      {UnsupportedCSSFeatures:['nesting'],OriginalTargetEnv:'line\nbreak'}])
    assert.throws(()=>snapshotOptions({...fixture,Options:bad}))
})

test('a CSS target label belongs to scan diagnostics and does not select browser prefixes',()=>{
  const row={...fixture,EntryPaths:['/main.css'],Files:{'/main.css':'a b{.c &{color:red;user-select:none}}'},
    Options:{Mode:'config.ModeBundle',AbsOutputFile:'/out.css',
      UnsupportedCSSFeatures:['nesting','is-pseudo-class'],OriginalTargetEnv:'chrome20'},
    ExpectedScanLog:'main.css: WARNING: Transforming this CSS nesting syntax is not supported in the configured target environment (chrome20)\n'+
      'NOTE: The nesting transform for this case must generate an ":is(...)" but the configured target environment does not support the ":is" pseudo-class.\n',
    Expected:'---------- /out.css ----------\n/* main.css */\n.c :is(a b) {\n  color: red;\n  user-select: none;\n}\n'}
  assert.equal(snapshotOptions(row).target,undefined)
  assert.equal(compareBundle(row,printBundle),undefined)
  assert.equal(compareBundle({...row,ExpectedScanLog:'',ExpectedCompileLog:row.ExpectedScanLog},printBundle),'Scan log differs')
  assert.equal(compareBundle({...row,Options:{...row.Options,OriginalTargetEnv:'engine-2'}},printBundle),'Scan log differs')
  const r=buildSync(snapshotOptions(row))
  assert.equal(r.warnings[0].text,'Transforming this CSS nesting syntax is not supported in the configured target environment')
  assert.equal(r.warnings[0].location.column,7)
})

test('a shared sheet reports a nesting diagnostic once at the original selector before wrapping',()=>{
  const options={files:{'main.css':'@import "./theme.css" screen;@import "./theme.css" print;',
    'theme.css':'a b{.c &{color:red}}'},entryPoints:['main.css'],bundle:true,write:false,
    supported:{nesting:false,'is-pseudo-class':false}}
  const result=printBundle(options)
  assert.equal(result.scanWarningCount,1)
  assert.deepEqual(result.warnings.map(w=>[w.id,w.location.file,w.location.column,w.location.length]),[
    ['unsupported-css-nesting','theme.css',7,1],
  ])
  assert.equal(printBundle({...options,logOverride:{'unsupported-css-nesting':'silent'}}).warnings.length,0)
  assert.throws(()=>printBundle({...options,logOverride:{'unsupported-css-nesting':'error'}}),
    e=>e.scanWarningCount===null && e.errors.length===1 && e.errors[0].location.file==='theme.css')
})

test('translate literal JSX, class field and output defaults without changing virtual inputs',()=>{
  const opts=extra=>snapshotOptions({...fixture,Options:{...fixture.Options,...extra}})
  const classic=opts({JSX:{Factory:['lib','h'],Fragment:['F'],SideEffects:true}})
  assert.equal(classic.jsxFactory,'lib.h')
  assert.equal(classic.jsxFragment,'F')
  assert.equal(classic.jsxSideEffects,true)
  assert.equal(classic.jsx,undefined)
  assert.equal(opts({JSX:{Preserve:true}}).jsx,'preserve')
  const dev=opts({JSX:{AutomaticRuntime:true,Development:true}})
  assert.equal(dev.jsx,'automatic')
  assert.equal(dev.jsxDev,true)
  const o=opts({TS:{UseDefineForClassFields:false},IgnoreDCEAnnotations:true,JSBanner:'// banner',
    OutputExtensionJS:'.cjs',AbsNodePaths:['/packages']})
  assert.deepEqual(o.tsconfigRaw,{compilerOptions:{useDefineForClassFields:false}})
  assert.equal(o.ignoreAnnotations,true)
  assert.deepEqual(o.banner,{js:'// banner'})
  assert.deepEqual(o.outExtension,{'.js':'.cjs'})
  assert.deepEqual(o.nodePaths,['/packages'])
  assert.equal(o.write,false)
  assert.deepEqual(o.files,{'/src/demo.js':'console.log(42)'})
  for(const settings of [{JSX:{Preserve:true,AutomaticRuntime:true}},{JSX:{Factory:['f()']}},
    {JSX:{Unknown:false}},{JSX:{Factory:[]}},{TS:{UseDefineForClassFields:1}},
    {TS:{UseDefineForClassFields:true,Extra:true}},{OutputExtensionJS:'../x'},{AbsNodePaths:['sub']}])
    assert.throws(()=>opts(settings),assert.AssertionError)
})

test('Go property filters keep RE2 anchors, line breaks and explicit quoted settings',()=>{
  const make=opts=>snapshotOptions({...fixture,Options:{...fixture.Options,...opts}})
  const o=make({MangleProps:'_$',ReserveProps:'^_.*_$',MangleQuoted:false})
  assert.equal(o.mangleQuoted,false)
  assert.equal(o.mangleProps.test('a_'),true)
  assert.equal(o.mangleProps.test('a_\n'),false)
  assert.equal(o.reserveProps.test('_'),false)
  assert.equal(o.reserveProps.test('__'),true)
  assert.equal(o.reserveProps.test('_outer_'),true)
  assert.equal(o.reserveProps.test('_a\nb_'),false)
  assert.equal(o.reserveProps.test('_a\rb_'),true)
  assert.equal(o.reserveProps.test('_a\u2028b_'),true)
  assert.equal(o.reserveProps.test('_a\u2029b_'),true)
  assert.equal(o.reserveProps.test('_🍀_'),true)
  const any=make({MangleProps:'.'}).mangleProps
  for(const x of ['', '\n', '\n\n']) assert.equal(any.test(x),false)
  for(const x of ['\r','\u2028','\u2029','\nX','🟢']) assert.equal(any.test(x),true)
  const prefix=make({MangleProps:'^_'})
  assert.equal(prefix.mangleProps.test('_foo'),true)
  assert.equal(prefix.mangleProps.test('x\n_foo'),false)
  assert.equal(Object.hasOwn(prefix,'reserveProps'),false)
  assert.equal(Object.hasOwn(prefix,'mangleQuoted'),false)
  assert.equal(make({MangleProps:'_',MangleQuoted:true}).mangleQuoted,true)
  assert.equal(make({MangleProps:'_'}).mangleProps.test('a_b'),true)
  assert.equal(make({MangleProps:'x'}).mangleProps.test('prefix'),true)
  assert.equal(make({MangleProps:'x'}).mangleProps.test('X'),false)
})

test('unknown property filters cannot reach the compiler or coerce arbitrary objects',()=>{
  let called=false
  const object={toString(){called=true;return '_'}}
  for(const invalid of [null,0,object,['_'],/_/,'(a+)+$','.*','(?i)x','__proto__','constructor','x\n','x\0']){
    for(const key of ['MangleProps','ReserveProps']) {
      const row={...fixture,Options:{MangleProps:'_',[key]:invalid}}
      assert.throws(()=>compareBundle(row,()=>{called=true}))
    }
  }
  for(const v of ['true',0,1,null,{},undefined])
    assert.throws(()=>snapshotOptions({...fixture,Options:{MangleProps:'_',MangleQuoted:v}}))
  assert.equal(called,false)
})

test('the snapshot adapter applies both property filters and still checks exact bytes',()=>{
  const input={...fixture,Files:{'/src/demo.js':'send(obj.keep, obj._both_, obj.rename_)'},
    Options:{Mode:'config.ModePassThrough',AbsOutputFile:'/out.js',MangleProps:'_$',ReserveProps:'^_.*_$'},
    Expected:'---------- /out.js ----------\nsend(obj.keep, obj._both_, obj.a);\n'}
  assert.equal(compareBundle(input,printBundle),undefined)
  assert.equal(compareBundle({...input,Expected:'---------- /out.js ----------\nsend(obj.keep, obj._both_, obj.b);\n'},printBundle),'Output differs')
})

test('legal comment modes compare every sidecar in order, including the link text',()=>{
  for(const [go,js] of [['None','none'],['Inline','inline'],['EndOfFile','eof'],
    ['LinkedWithComment','linked'],['ExternalWithoutComment','external']]) {
    assert.equal(snapshotOptions({...fixture,Options:{LegalComments:'config.LegalComments'+go}}).legalComments,js)
  }
  assert.throws(()=>snapshotOptions({...fixture,Options:{LegalComments:'toString'}}))
  const row={...fixture,Options:{...fixture.Options,LegalComments:'config.LegalCommentsLinkedWithComment'},
    Files:{'/src/demo.js':'//! Sample\nconsole.log(42)'},
    Expected:'---------- /out.js.LEGAL.txt ----------\n//! Sample\n\n---------- /out.js ----------\n// src/demo.js\nconsole.log(42);\n/*! For license information please see out.js.LEGAL.txt */\n'}
  assert.equal(compareBundle(row,printBundle),undefined)
  assert.equal(compareBundle({...row,Expected:fixture.Expected},printBundle),'Output differs')
})

test('stdout CSS failures occur during scanning and keep the importing site',()=>{
  const row={...fixture,Files:{'/src/demo.js':'import "./dep.css"','/src/dep.css':'a{}'},
    Options:{Mode:'config.ModeBundle',WriteToStdout:true},Expected:null,
    ExpectedScanLog:'src/demo.js: ERROR: Cannot import "src/dep.css" into a JavaScript file without an output path configured\n'}
  assert.equal(snapshotOptions(row).outdir,undefined)
  assert.equal(compareBundle(row,printBundle),undefined)
  assert.equal(compareBundle({...row,ExpectedScanLog:row.ExpectedScanLog.replace('dep.css','wrong.css')},printBundle),'Scan log differs')
})

test('metafile output follows the final file directly, including a final newline',()=>{
  const row={...fixture,Options:{...fixture.Options,NeedsMetafile:true},
    Expected:'---------- /out.js ----------\nx();\n---------- metafile.json ----------\n{\n  "inputs": {},\n  "outputs": {}\n}\n'}
  const files=[{path:'/out.js',contents:Buffer.from('x();\n')}]
  const run=()=>({outputFiles:files,metafile:{inputs:{},outputs:{}},warnings:[],errors:[]})
  assert.equal(compareBundle(row,run),undefined)
  assert.equal(compareBundle({...row,Expected:row.Expected.replace('inputs','other')},run),'Output differs')
  assert.ok(compareBundle(row,()=>({...run(),metafile:undefined})))
  assert.equal(snapshotOptions({...row,Options:{SourceMap:'config.SourceMapLinkedWithComment'}}).sourcemap,'linked')
  assert.throws(()=>snapshotOptions({...row,Options:{SourceMap:'prototype'}}))
})

test('processed define values distinguish constants, paths and pure calls',()=>{
  const adapt=Defines=>snapshotOptions({...fixture,Options:{...fixture.Options,Defines}})
  const options=adapt([
    {KeyParts:['__proto__'],Constant:'safe'},
    {KeyParts:['site'],Constant:'a"\n🌍'},
    {KeyParts:['old'],Parts:['newRoot','alias']},
    {KeyParts:['import','meta','version'],Constant:17},
    {KeyParts:['empty'],Constant:null},
    {KeyParts:['clean','call'],Pure:true},
  ])
  assert.deepEqual(options.define,{['__proto__']:'"safe"',site:'"a\\"\\n🌍"',old:'newRoot.alias',
    'import.meta.version':'17',empty:'null'})
  assert.deepEqual(options.pure,['clean.call'])
  assert.equal(Object.getPrototypeOf(options.define),Object.prototype)
  assert.equal(adapt([{KeyParts:['test'],Pure:true}]).define,undefined)
  const first={KeyParts:['name'],Constant:'x'}
  for(const malformed of [null,{},[],[first,first],[{...first,Pure:true}],[{...first,Constant:{}}],
    [{...first,Constant:2.1}],[{KeyParts:['a.b'],Pure:true}],[{KeyParts:['thing'],Parts:[]}],
    [{KeyParts:['thing'],Parts:['eval()']}],[{KeyParts:['thing'],Unknown:true}],[{KeyParts:['thing'],Pure:false}]]){
    assert.throws(()=>adapt(malformed))
  }
  const sample={...fixture,Options:{...fixture.Options,Defines:[
    {KeyParts:['settings','id'],Constant:42}
  ]},Files:{'/src/demo.js':'console.log(settings.id)'}}
  assert.equal(compareBundle(sample,printBundle),undefined)
})

test('DropLabels forwards exact label strings and rejects malformed options',()=>{
  const row=DropLabels=>({...fixture,Options:{...fixture.Options,DropLabels}})
  assert.deepEqual(snapshotOptions(row(['Trace','展示'])).dropLabels,['Trace','展示'])
  assert.deepEqual(snapshotOptions(row([])).dropLabels,[])
  for(const v of [1,'Trace',[null],['a,b'],['a\0b']]) assert.throws(()=>snapshotOptions(row(v)))
})

test('stdin-only fixtures use the given virtual resolver directory and preserve parse errors',()=>{
  const row={...fixture,Files:{'/input/msg.js':'export let greeting="hello"'},EntryPaths:[],
    Options:{...fixture.Options,Stdin:{AbsResolveDir:'/input',Contents:'import {greeting} from "./msg";say(greeting)'}}}
  const options=snapshotOptions(row)
  assert.deepEqual(options.stdin,{contents:'import {greeting} from "./msg";say(greeting)',resolveDir:'/input'})
  assert.equal(options.write,false)
  assert.match(printBundle(options).outputFiles[0].text,/say\(greeting\)/)
  for(const input of [{Contents:'x',AbsResolveDir:'relative'},{Contents:4,AbsResolveDir:'/input'},
    {AbsResolveDir:'/input',Contents:'x',Loader:'js'},{Contents:'x',AbsResolveDir:'/app/../dir'}])
    assert.throws(()=>snapshotOptions({...row,Options:{...row.Options,Stdin:input}}))
  assert.throws(()=>snapshotOptions({...fixture,EntryPaths:[]}))
})

test('a declarative resolution prefix uses the virtual file provider and preserves module identity',()=>{
  const rule={prefix:'@src/',replacement:'/dir/'}
  const row={...fixture,Files:{'/src/demo.js':'import "@src/x.js";import "../dir/x.js"','/dir/x.js':'console.log(8)'},
    Options:{...fixture.Options,Plugins:rule},Expected:'---------- /out.js ----------\n// dir/x.js\nconsole.log(8);\n'}
  assert.equal(compareBundle(row,printBundle),undefined)
  assert.equal(compareBundle({...row,Files:{'/src/demo.js':'import "@src/x.js"'}},printBundle),'Build failed')
  for(const r of [null,{},()=>{},[rule],{...rule,prefix:'.*'},{...rule,replacement:'file:///dir/'},
    {...rule,replacement:'/a/../'},{...rule,replacement:'//host/'},{...rule,onResolve(){}}]) {
    assert.throws(()=>snapshotOptions({...row,Options:{...row.Options,Plugins:r}}))
    assert.throws(()=>printBundle(snapshotOptions(fixture),undefined,undefined,false,r),/Invalid virtual file prefix/)
  }
})
