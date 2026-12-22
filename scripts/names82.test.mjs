import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {snapshotOptions} from './bundle-snapshots.mjs'

const script=fileURLToPath(new URL('./upstream-bundles.go',import.meta.url))
const row={Helper:'expectBundled',Expected:'',ExpectedScanLog:'',ExpectedCompileLog:'',
  AbsWorkingDir:'',Files:{'/one.js':'','/two.js':''},EntryPaths:['/one.js'],Options:{}}

test('the Unix reader verifies literal paths, placeholder types, aliases and package bindings',t=>{
  const dir=mkdtempSync(join(tmpdir(),'reader-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const fixtures=join(dir,'internal','bundler_tests'),snaps=join(fixtures,'snapshots')
  mkdirSync(snaps,{recursive:true})
  const header='package bundler_tests\nimport ("testing";"github.com/evanw/esbuild/internal/config";"github.com/evanw/esbuild/internal/bundler")\n'
  const body=`files:map[string]string{"/one.js":"print(1)"},entryPathsAdvanced:[]bundler.EntryPoint{
    {InputPath:"/one.js",OutputPath:"lib/one",InputPathInFileNamespace:true}},
    options:config.Options{EntryPathTemplate:[]config.PathTemplate{
      {Data:"./",Placeholder:config.DirPlaceholder},{Data:"/",Placeholder:config.NamePlaceholder},{Data:"-end"}},
      PackageAliases:map[string]string{"kit/sub":"pkg"}}`
  const go=(id,body)=>'func Test'+id+'(t *testing.T){demo.expectBundled(t,bundled{'+body+'})}\n'
  const inputs={Original:body,WrongType:body.replace('config.PathTemplate','config.NotTemplate'),
    WrongPlaceholder:body.replace('config.NamePlaceholder','other.NamePlaceholder'),
    Computed:body.replace('"/",Placeholder','helper(),Placeholder'),Brackets:body.replace('"-end"','"[hash]"'),
    Duplicate:body.replace('Data:"-end"','Data:"a",Data:"b"'),MissingInput:body.replace('InputPath:"/one.js",',''),
    Namespace:body.replace('Namespace:true','Namespace:truth'),WrongEntry:body.replace('bundler.EntryPoint','other.EntryPoint'),
    InvalidMap:body.replace('"kit/sub":"pkg"','"kit/sub":"pkg","kit/sub":"lib"'),Call:body.replace('"pkg"','pkg()'),
    WrongAlias:body.replace('"kit/sub"','"kit/../sub"')}
  writeFileSync(join(fixtures,'bundler_reader_test.go'),header+'var demo=suite{name:"sample"}\n'+
    Object.entries(inputs).map(([id,args])=>go(id,args)).join(''))
  writeFileSync(join(fixtures,'bundler_other_test.go'),header.replace('evanw/esbuild/internal/bundler','other/bundler')+go('Other',body))
  writeFileSync(join(snaps,'snapshots_sample.txt'),[...Object.keys(inputs),'Other'].map(n=>'Test'+n+'\nexpected').join(
    '\n================================================================================\n'))
  const {Checks,Pending}=JSON.parse(execFileSync('go',['run',script,dir]))
  assert.deepEqual(Checks.map(x=>x.Name),['TestOriginal'])
  assert.equal(Pending.length,Object.keys(inputs).length)
  const check=Checks[0]
  assert.deepEqual(check.EntryPaths,[])
  assert.deepEqual(check.EntryPathsAdvanced,[{InputPath:'/one.js',OutputPath:'lib/one',InputPathInFileNamespace:true}])
  assert.deepEqual(check.Options.EntryPathTemplate,[
    {Data:'./',Placeholder:'config.DirPlaceholder'},{Data:'/',Placeholder:'config.NamePlaceholder'},{Data:'-end'}])
  assert.deepEqual(check.Options.PackageAliases,{'kit/sub':'pkg'})
  assert.equal(snapshotOptions(check).entryNames,'./[dir]/[name]-end')
})

test('paths and aliases retain declaration order and literal placeholder spelling',()=>{
  const args={...row,EntryPathsAdvanced:[{InputPath:'/two.js'}, {InputPath:'/one.js',OutputPath:'other/name'}],
    Options:{EntryPathTemplate:[{Data:'code/',Placeholder:'config.NamePlaceholder'}],
      AssetPathTemplate:[{Placeholder:'config.ExtPlaceholder'},{Data:'/',Placeholder:'config.HashPlaceholder'}],
      ChunkPathTemplate:[{Data:'chunks/',Placeholder:'config.DirPlaceholder'},{Data:'-tail',Placeholder:'config.NoPlaceholder'}],
      PackageAliases:{'kit/sub':'lib'}}}
  const options=snapshotOptions(args)
  assert.deepEqual(options.entryPoints,['/one.js','/two.js',{in:'/one.js',out:'other/name'}])
  assert.deepEqual(options.alias,{'kit/sub':'lib'})
  assert.equal(options.entryNames,'code/[name]')
  assert.equal(options.chunkNames,'chunks/[dir]-tail')
  assert.equal(options.assetNames,'[ext]/[hash]')
  for(const fields of [{EntryPathsAdvanced:[{InputPath:'/one.js',Unexpected:true}]},
    {EntryPathsAdvanced:[{InputPath:'absent',InputPathInFileNamespace:true}]},
    {Options:{PackageAliases:{a:1}}},{Options:{EntryPathTemplate:[{Data:'[dir]'}]}},
    {Options:{AssetPathTemplate:[{Placeholder:'config.UnknownPlaceholder'}]}},
    {Options:{ChunkPathTemplate:[{Data:'../outside'}]}}])
    assert.throws(()=>snapshotOptions({...row,...fields}))
})
