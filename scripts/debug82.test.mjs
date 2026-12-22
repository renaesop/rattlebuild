import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {snapshotOptions,compareBundle} from './bundle-snapshots.mjs'

test('reader admits only literal debug settings and reachable debug logs',t=>{
  const root=mkdtempSync(join(tmpdir(),'reader-debug-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'internal','bundler_tests')
  mkdirSync(join(dir,'snapshots'),{recursive:true})
  const sample=(name,debug,expected)=>`func Test${name}(t *testing.T) {
    sample.expectBundled(t,bundled{
      files:map[string]string{"/main.js":"send(1)"},entryPaths:[]string{"/main.js"},
      options:config.Options{Mode:config.ModeBundle,AbsOutputFile:"/out.js"},
      debugLogs:${debug},expectedScanLog:${JSON.stringify(expected)},
    })
  }\n`
  writeFileSync(join(dir,'bundler_default_test.go'),`package bundler_tests
    import ("testing"; "github.com/evanw/esbuild/internal/config")
    var sample=suite{name:"js"}
    var enabled=true
    `+sample('Observed','true','main.js: DEBUG: one\n')+sample('NoLog','false','')+
      sample('Dynamic','enabled','')+sample('Unreachable','false','DEBUG: dead\n'))
  const body=['Observed','NoLog','Dynamic','Unreachable'].map(name=>'Test'+name+'\n---------- /out.js ----------\nsend(1);\n')
  writeFileSync(join(dir,'snapshots','snapshots_js.txt'),body.join('\n'+'='.repeat(80)+'\n'))
  const reader=fileURLToPath(new URL('./upstream-bundles.go',import.meta.url))
  const {Checks,Pending}=JSON.parse(execFileSync('go',['run',reader,root]))
  assert.deepEqual(Checks.map(x=>[x.Name,x.DebugLogs]),[['TestObserved',true],['TestNoLog',false]])
  assert.equal(Pending.length,2)
})

test('debug logs keep note order, phase boundaries, locations and severity order',()=>{
  const row={Helper:'expectBundled',Files:{'/main.js':''},EntryPaths:['/main.js'],AbsWorkingDir:'/',
    Options:{Mode:'config.ModeBundle',AbsOutputFile:'/out.js'},DebugLogs:true,
    Expected:'---------- /out.js ----------\n',
    ExpectedScanLog:'main.js: WARNING: notice\nmain.js: DEBUG: detail\nextra.js: NOTE: why\nmain.js: DEBUG: later\n',
    ExpectedCompileLog:'DEBUG: linking\n'}
  const loc=(column,file='main.js')=>({file,line:1,column,length:1})
  const result={warnings:[{location:loc(1),text:'notice',notes:[]}],errors:[],scanWarningCount:1,
    debugMessages:[{location:loc(4),text:'later',notes:[]},{location:loc(1),text:'detail',notes:[{location:loc(0,'extra.js'),text:'why'}]},
      {location:null,text:'linking',notes:[]}],scanDebugCount:2,outputFiles:[{path:'/out.js',contents:new Uint8Array()}]}
  assert.equal(snapshotOptions(row).logLevel,'debug')
  assert.equal(compareBundle(row,()=>result),undefined)
  assert.ok(compareBundle(row,()=>({...result,scanDebugCount:1})))
  assert.ok(compareBundle(row,()=>({...result,debugMessages:[]})))
  assert.ok(compareBundle({...row,ExpectedCompileLog:'',ExpectedScanLog:''},()=>({...result,warnings:[],scanWarningCount:0})))
  assert.throws(()=>snapshotOptions({...row,DebugLogs:false}))
  assert.throws(()=>snapshotOptions({...row,DebugLogs:'true'}))
})
