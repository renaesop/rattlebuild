import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {snapshotOptions} from './bundle-snapshots.mjs'

test('read preserved JSX and a literal fragment without evaluating Go expressions',t=>{
  const root=mkdtempSync(join(tmpdir(),'reader-jsx-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'internal','bundler_tests')
  mkdirSync(join(dir,'snapshots'),{recursive:true})
  const cases={
    Keep:'Parse:true,Preserve:true',
    Text:'Fragment:config.DefineExpr{Constant:&js_ast.EString{Value:helpers.StringToUTF16("tag")}}',
    Unknown:'Fragment:config.DefineExpr{Constant:&js_ast.EString{Value:helpers.StringToUTF16(run())}}',
    Other:'Fragment:config.DefineExpr{Constant:&js_ast.EString{Value:other.StringToUTF16("tag")}}',
    Alter:'Parse:true',
    Dynamic:'Parse:dynamic(),Preserve:true',
  }
  const sample=([name,options])=>`func Test${name}(t *testing.T) {
    sample.expectBundled(t,bundled{
      files:map[string]string{"/main.jsx":"<></>"},entryPaths:[]string{"/main.jsx"},
      options:config.Options{Mode:config.ModeBundle,AbsOutputFile:"/out.js",JSX:config.JSXOptions{${options}}},
    })
  }\n`
  writeFileSync(join(dir,'bundler_default_test.go'),`package bundler_tests
    import ("testing"; "github.com/evanw/esbuild/internal/config"; "github.com/evanw/esbuild/internal/js_ast"; "github.com/evanw/esbuild/internal/helpers")
    var sample=suite{name:"sample"}
    `+Object.entries(cases).map(sample).join(''))
  const body=Object.keys(cases).map(name=>'Test'+name+'\n---------- /out.js ----------\n')
  writeFileSync(join(dir,'snapshots','snapshots_sample.txt'),body.join('\n'+'='.repeat(80)+'\n'))
  const reader=fileURLToPath(new URL('./upstream-bundles.go',import.meta.url))
  const {Checks,Pending}=JSON.parse(execFileSync('go',['run',reader,root]))
  assert.deepEqual(Checks.map(x=>[x.Name,x.Options.JSX]),[['TestKeep',{Parse:true,Preserve:true}],['TestText',{Fragment:{Constant:'tag'}}]])
  assert.equal(Pending.length,4)
  assert.equal(snapshotOptions(Checks[0]).jsx,'preserve')
  assert.equal(snapshotOptions(Checks[1]).jsxFragment,'"tag"')
})

test('JSX literal configuration cannot be confused with a member path or evaluated',()=>{
  const opts=JSX=>snapshotOptions({Helper:'expectBundled',Files:{'/main.jsx':'<></>'},EntryPaths:['/main.jsx'],AbsWorkingDir:'/',
    Options:{Mode:'config.ModeBundle',AbsOutputFile:'/out.js',JSX},Expected:'---------- /out.js ----------\n',ExpectedScanLog:'',ExpectedCompileLog:''})
  assert.equal(opts({Fragment:{Constant:'x()'}}).jsxFragment,'"x()"')
  assert.equal(opts({Fragment:['x']}).jsxFragment,'x')
  assert.throws(()=>opts({Fragment:{Constant:{}}}))
  assert.throws(()=>opts({Fragment:{Constant:'x',Parts:['x']}}))
  assert.throws(()=>opts({Parse:true}))
  assert.throws(()=>opts({Parse:false,Preserve:true}))
})
