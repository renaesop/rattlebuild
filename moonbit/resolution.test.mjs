// OpenAI Codex assisted. Keep each warm path equivalent to a fresh link.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build,context} from './build.mjs'

test('a branch of a component tree can switch from a directory to a file and back',async()=>{
  const relink=context()
  const files={'main.ts':"export {Card} from './ui'","ui/index.ts":"export {Card} from './Card.js'",
    'ui/Card.tsx':"export const Card=()=> <b>测试</b>"}
  const config={entry:'main.ts',files,jsx:'automatic',packages:['react']}
  async function step(expected){
    const linked=await relink(config)
    assert.deepEqual(linked,await build(config))
    assert.deepEqual(linked.routes[0].visits.map(v=>v.source),['main.ts',...expected])
  }
  await step(['ui/index.ts','ui/Card.tsx'])
  files['ui/Card.ts']='export const Card=4'
  await assert.rejects(relink(config),/ui\/index.ts: ambiguous .*Card.ts or ui\/Card.tsx/)
  files['ui/Card.js']='export const Card=42'
  await step(['ui/index.ts','ui/Card.js'])
  files['ui.ts']='export const Card=2'
  await step(['ui.ts'])
  delete files['ui.ts']
  delete files['ui/Card.ts']
  delete files['ui/Card.js']
  await step(['ui/index.ts','ui/Card.tsx'])
  delete files['ui/index.ts']
  await assert.rejects(relink(config),/main.ts: cannot resolve \.\/ui/)
})

test('text and package requests never borrow a directory or a renamed source',async()=>{
  for(const [specifier,file] of [['./info?raw','info/index.ts'],['./info.js?raw','info.ts'],['info','info/index.js']]){
    await assert.rejects(build({entry:'main.js',files:{
      'main.js':"import '"+specifier+"'",[file]:'export default 1'
    }}),/cannot resolve|relative imports required/)
  }
})
