import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {snapshotOptions} from './bundle-snapshots.mjs'

const script=fileURLToPath(new URL('./upstream-bundles.go',import.meta.url))
const header=`package bundler_tests
import ("testing";"github.com/evanw/esbuild/internal/config";"github.com/evanw/esbuild/internal/js_ast";"github.com/evanw/esbuild/internal/helpers")
var sample = suite{name:"ts"}
`
const key='DefineExpr:&config.DefineExpr'
const ids=`IdentifierDefines:map[string]config.DefineData{
 "alias":{${key}{Parts:[]string{"base"}}},
 "literal":{${key}{Constant:&js_ast.EString{Value:helpers.StringToUTF16("v\\n\\\"")}}},}`
const dots=`DotDefines:map[string][]config.DefineData{
 "path":{{KeyParts:[]string{"obj","path"},${key}{Parts:[]string{"other","name"}}},
 {KeyParts:[]string{"config","path"},${key}{Constant:&js_ast.ENumber{Value:15}}}},}`
const definitions=(...fields)=>'&config.ProcessedDefines{'+fields.join(',')+'}'
function fixtures(t,items,prelude=header){
  const root=mkdtempSync(join(tmpdir(),'tables-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'internal','bundler_tests')
  mkdirSync(join(dir,'snapshots'),{recursive:true})
  writeFileSync(join(dir,'bundler_ts_test.go'),prelude+items.map((table,i)=>`
    func TestData${i}(t *testing.T){
      sample.expectBundled(t,bundled{files:map[string]string{"/in.ts":"read()"},entryPaths:[]string{"/in.ts"},
        options:config.Options{Mode:config.ModePassThrough,AbsOutputDir:"/out",Defines:${table}}})
    }`).join('\n'))
  writeFileSync(join(dir,'snapshots','snapshots_ts.txt'),items.map((_,i)=>'TestData'+i+'\n  expected\n').join('\n================================================================================\n'))
  return JSON.parse(execFileSync('go',['run',script,root]))
}

test('literal processed maps retain scope keys, dotted buckets, constant strings and aliases',t=>{
  const {Checks,Pending}=fixtures(t,[definitions(ids,dots),definitions(ids),definitions(dots)])
  assert.deepEqual(Pending,[])
  const entries=[
    {KeyParts:['alias'],Parts:['base']},{KeyParts:['literal'],Constant:'v\n"'},
    {KeyParts:['obj','path'],Parts:['other','name']},{KeyParts:['config','path'],Constant:15},
  ]
  assert.deepEqual(Checks.map(x=>x.Options.Defines),[entries,entries.slice(0,2),entries.slice(2)])
  assert.equal(Checks[0].Expected,'  expected\n')
  assert.deepEqual(snapshotOptions(Checks[0]).define,{alias:'base',literal:'"v\\n\\\""','obj.path':'other.name','config.path':'15'})
})
test('reject computed maps, duplicate paths, wrong buckets, unrecognized constructors and flags',t=>{
  const bad=[
    definitions(),definitions(ids,ids),definitions(ids,dots.replace('"path":','"unknown":')),
    definitions(ids.replace('"alias":','f():')),definitions(ids.replace('"alias":','"a.b":')),
    definitions(ids.replace('"literal":','"alias":')),definitions(ids.replace('"base"','read()')),
    definitions(ids.replace('config.DefineData','custom.DefineData')),definitions(ids.replace('map[string]','map[int]')),
    definitions(ids.replace('helpers.StringToUTF16','other.StringToUTF16')),definitions(ids.replace('DefineExpr:','Flags:3,DefineExpr:')),
    definitions(dots.replace('[]config.DefineData','[2]config.DefineData')),
    definitions(dots.replace('"obj","path"','"path"')),definitions(dots.replace('"obj"','"config"')),
    definitions(dots.replace('Value:15','Value:dynamic()')),definitions(ids).slice(1),
    definitions(ids).replace('config.ProcessedDefines','other.ProcessedDefines'),
  ]
  assert.equal(fixtures(t,bad).Pending.length,bad.length)
  assert.equal(fixtures(t,[definitions(ids)],header+'var helpers=other\n').Pending.length,1)
})
