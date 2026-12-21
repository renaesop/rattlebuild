import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {compare} from '../scripts/compat-coverage.mjs'
import {failureGroups} from '../scripts/compat-groups.mjs'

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

test('failure summaries count variants separately without publishing arbitrary text',()=>{
  assert.deepEqual(failureGroups([
    'internal/js_parser/js_parser_test.go/TestLoop:3:5',
    'internal/js_parser/js_parser_test.go/TestLoop:3:5:range-1:mangle',
    'internal/css_parser/css_parser_test.go/TestLoop:1:2',
    'js-api-tests/buildTests/case',
    'internal/js_parser/js_parser_test.go/TestUnexpected|text:4:1',
    '__proto__/untrusted',
  ]),[
    {area:'JavaScript parser',count:2,tests:[['TestLoop',2]]},
    {area:'Other',count:2,tests:[]},
    {area:'CSS parser',count:1,tests:[['TestLoop',1]]},
    {area:'JavaScript API',count:1,tests:[]},
  ])
})

test('path failures report only the recognized upstream path suites',()=>{
  assert.deepEqual(failureGroups([
    'internal/fs/fs_mock_test.go/TestMockFSRelWindows:227:2',
    'pkg/api/api_impl_test.go/TestStripDirPrefix:37:2',
    'pkg/other/api_impl_test.go/TestIgnored:38:2',
    'internal/other/fs_mock_test.go/TestIgnored:2:3',
  ]),[
    {area:'Other',count:2,tests:[]},
    {area:'Directory prefixes',count:1,tests:[['TestStripDirPrefix',1]]},
    {area:'Virtual paths',count:1,tests:[['TestMockFSRelWindows',1]]},
  ])
})
