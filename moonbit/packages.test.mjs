import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,context} from './build.mjs'
const entry='ui.tsx'
const input={entry,jsx:'automatic',files:{
 'ui.tsx':"import {theme} from '@one/kit/style';export const row=<span>{theme}</span>;export const view=()=>import('charts/lazy')",
 'local.js':'export const theme=1'
},packages:['@one/kit','charts','react','unused']}
test('dependencies include reachable scoped, deferred and compiler-introduced paths',async()=>{
 const run=context()
 const out=await run(input)
 assert.deepEqual([...out.external].sort(),['@one/kit/style','charts/lazy','react/jsx-runtime'])
 assert.deepEqual(out.omitted,['local.js'])
 const cfg={...input,imports:{'@one/kit/style':'local.js'}}
 assert.deepEqual((await run(cfg)).external,['charts/lazy','react/jsx-runtime'])
 await assert.rejects(run({...input,packages:['@one/kit','charts']}),/react\/jsx-runtime/)
 assert.deepEqual(await run(input),out)
})
test('host packages are opt-in and cannot hide unknown or malformed paths',async()=>{
 for(const name of ['react/jsx-runtime','@scope','@/x','node:fs','./pkg','@one/kit/a','..','lib#fragment']){
  await assert.rejects(build({...input,packages:[name]}),/package root/)
 }
 await assert.rejects(build({...input,packages:'react'}),/package names/)
 await assert.rejects(build({...input,packages:['react','react']}),/duplicate package/)
 await assert.rejects(build({...input,packages:['react','@one/kit-long','charts']}),/relative imports/)
})
