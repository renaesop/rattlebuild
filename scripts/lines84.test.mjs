import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {snapshotOptions} from './bundle-snapshots.mjs'

test('Unix bundle inventory reads only literal nonnegative line limits',t=>{
  const dir=mkdtempSync(join(tmpdir(),'line-inventory-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const fixtures=join(dir,'internal','bundler_tests'),snaps=join(fixtures,'snapshots')
  mkdirSync(snaps,{recursive:true})
  const values=['12','0','12+1','-1','2147483648','032','"7"','f()']
  const header='package bundler_tests\nimport ("testing";"github.com/evanw/esbuild/internal/config")\nvar group=suite{name:"custom"}\n'
  const source=values.map((value,i)=>'func TestLimit'+i+'(t *testing.T){group.expectBundled(t,bundled{files:map[string]string{"/x.js":"ok()"},entryPaths:[]string{"/x.js"},options:config.Options{LineLimit:'+value+'}})}\n')
  writeFileSync(join(fixtures,'bundler_limit_test.go'),header+source.join(''))
  writeFileSync(join(snaps,'snapshots_custom.txt'),values.map((_,i)=>'TestLimit'+i+'\nexpected')
    .join('\n================================================================================\n'))
  const script=fileURLToPath(new URL('./upstream-bundles.go',import.meta.url))
  const {Checks,Pending}=JSON.parse(execFileSync('go',['run',script,dir]))
  assert.deepEqual(Checks.map(x=>x.Options.LineLimit),[12,0])
  assert.equal(Pending.length,6)
  assert.deepEqual(Checks.map(x=>snapshotOptions(x).lineLimit),[12,0])
  for(const value of [-1,2.5,'3',2147483648])
    assert.throws(()=>snapshotOptions({...Checks[0],Options:{LineLimit:value}}))
})
