import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import {failureGroups} from './compat-groups.mjs'

const report = JSON.parse(readFileSync('.tools/upstream.json','utf8'))
assert.equal(report.selection,'all')
assert.equal(report.commit,'609683d892977362a0f99026cb74b96263d728a9')
const {groups,passed,failed,pending} = report
assert.equal(new Set([...passed,...failed]).size, passed.length + failed.length)
console.log('## esbuild v0.28.2 compatibility\n')
console.log('| Group | Passed | Failed |')
console.log('| --- | ---: | ---: |')
for (const [group,counts] of Object.entries(groups)) {
  assert.match(group,/^[a-zA-Z-]+$/)
  console.log('| ' + group + ' | ' + counts.passed + ' | ' + counts.failed + ' |')
}
console.log('| **Executed** | **' + passed.length + '** | **' + failed.length + '** |')
if (failed.length) {
  console.log('\n### Failures by area\n')
  console.log('| Area | Failed checks | Largest Go test groups |')
  console.log('| --- | ---: | --- |')
  for(const {area,count,tests} of failureGroups(failed)) {
    const largest=tests.slice(0,3).map(([name,n])=>name+' ('+n+')').join(', ')
    console.log('| '+area+' | '+count+' | '+largest+' |')
  }
}
if (pending.length) {
  const count = prefix => pending.filter(id=>id.startsWith(prefix)).length
  console.log('\nCoverage is incomplete. Tracked separately are ' + count('go-function/') +
    ' Go functions, ' + count('go-helper/') + ' unmapped helper calls and ' + count('make/') +
    ' Make targets. These groups overlap and are excluded from both columns.')
}
console.log('\nThe strict check fails for any failed assertion or pending integration.')
