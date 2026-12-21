import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {runIsolated} from '../scripts/upstream-child.mjs'

test('a late error, premature exit or timeout fails exactly the affected test',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'isolated-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const script=join(dir,'test.cjs')
  writeFileSync(script,[
    'const id = process.argv[2]',
    'if(id==="0") process.exit(0)',
    'if(id==="1") setImmediate(()=>{throw new Error("late")})',
    'if(id==="2") setInterval(()=>{},100)',
    'process.send(id!=="3")',
  ].join('\n'))
  assert.deepEqual(await Promise.all([0,1,2,3,4].map(i=>runIsolated(script,dir,i,i===2?250:5000))),
    [false,false,false,false,true])
})
