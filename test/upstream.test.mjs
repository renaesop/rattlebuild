import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {compare} from '../scripts/compat-coverage.mjs'

const commit = '609683d892977362a0f99026cb74b96263d728a9'
const snapshot = {commit, passed:['one','two'], failed:['three']}
const run = {commit, selection:'all', passed:['one','three'], failed:['two'],pending:['other']}

test('the complete upstream Git archive stays pinned',()=>{
  const bytes = readFileSync(new URL('./upstream/esbuild-0.28.2.tar.gz',import.meta.url))
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'fa870f3d0b8428579f410bdc8f6e61037383c45eaeee718d1e934c9b3a4d2e34')
})

test('a newly passing check cannot hide a regression or a missing check',()=>{
  assert.deepEqual(compare(snapshot,run),{missing:[],regressions:['two'],fixed:['three'],added:[]})
  const change={...run,failed:['four'],pending:['two']}
  assert.deepEqual(compare(snapshot,change),{missing:['two'],regressions:[],fixed:['three'],added:['four']})
  assert.deepEqual(compare(snapshot,{...run,passed:['one','two','three'],failed:[]}),
    {missing:[],regressions:[],fixed:['three'],added:[]})
})

test('invalid or partial reports are rejected',()=>{
  assert.throws(()=>compare(snapshot,{...run,selection:'--cli'}),/complete/)
  assert.throws(()=>compare(snapshot,{...run,commit:'other'}),/commit/)
  assert.throws(()=>compare(snapshot,{...run,failed:['one']}),/duplicate/)
  assert.throws(()=>compare({...snapshot,failed:['two']},run),/duplicate/)
})
