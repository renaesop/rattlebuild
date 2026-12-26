import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {context,build,emit} from './build.mjs'
import card from './card.json' with {type:'json'}

test('the local JSX sample produces a tree without a React global',async()=>{
 const folder=await mkdtemp(join(tmpdir(),'check-rattle-tree-'))
 try {
  const out=await build(card)
  const dir=join(folder,'esm')
  const {entry}=await emit(out,dir)
  const module=await import(pathToFileURL(join(dir,entry)))
  assert.equal(globalThis.React,undefined)
  const result=module.Status({count:7})
  assert.equal(result.type,'section')
  assert.equal(result.props.className,'card')
  assert.deepEqual(result.props.children.map(c=>[c.type,c.props.children]),[['b','待处理'],['span',7]])
  assert.deepEqual(out.omitted,['Draft.jsx'])
  assert.deepEqual(out.external,[])
 }finally{await rm(folder,{recursive:true,force:true})}
})

test('switching modes keeps hot and cold output identical even after an error',async()=>{
 const hot=context()
 const host={...card,imports:{'@/labels':'labels.js'},external:['react/jsx-runtime']}
 for (const config of [card,host,{...card,jsx:'classic'},host,card]) {
  const result=await hot(config)
  assert.deepEqual(result,await build(config))
  assert.deepEqual(result.external,config.external??[])
  await assert.rejects(hot({...host,external:['react']}),/relative imports required: react\/jsx-runtime/)
 }
})

test('local paths are linked across an intervening host import and a lazy edge',async()=>{
 const entry='page.js'
 const src="import './early'; export {foo} from 'view'; export const open=()=>import('@/late'); import('view/tools')"
 const out=await build({entry,external:['view/tools','unused','view'],imports:{'@/late':'lib/lazy.js'},
   files:{[entry]:src,'early.js':'','lib/lazy.js':''}})
 const file=out.files.find(f=>f.source===entry)
 assert.deepEqual(out.external,['view','view/tools'])
 assert.deepEqual(file.links,['early.js','lib/lazy.js'])
 const spec=id=>'./'+out.files.find(f=>f.source===id).name
 assert.equal(file.code,src.replace('./early',spec('early.js')).replace('@/late',spec('lib/lazy.js')))
 assert.deepEqual(out.routes[0].visits.map(x=>x.depth),[0,0,1])
})

test('rebinding an alias invalidates the graph without keeping stale modules',async()=>{
 const run=context()
 const files={'main.js':"export * from '@shop/card'",'first.js':'export const n=1','second.js':'export const n=2'}
 const config=file=>({entry:'main.js',files,imports:{'@shop/card':file}})
 const a=await run(config('first.js'))
 await assert.rejects(run(config('unknown.js')),/missing alias target/)
 const b=await run(config('second.js'))
 assert.deepEqual(a.omitted,['second.js'])
 assert.deepEqual(b.omitted,['first.js'])
 assert.deepEqual(b,await build(config('second.js')))
})

test('reject invalid config, ambiguous ownership, and unlisted subpaths',async()=>{
 const base={entry:'a.js',files:{'a.js':"import 'lib/view'"}}
 for(const [opts,error] of [
   [{jsx:'guess'},/Expected classic/],[{imports:[]},/import mapping/],
   [{imports:{lib:null}},/filename/],[{external:'lib'},/list of host/],
   [{external:['lib/view','lib/view']},/conflicting/],
   [{external:['lib/view'],imports:{'lib/view':'a.js'}},/conflicting/],
   [{external:['lib']},/relative imports/],[{imports:{lib:'a.js'}},/relative imports/],
   [{imports:{'./other':'a.js'}},/invalid import alias/],
   [{external:['node:fs']},/invalid host import/],
 ])await assert.rejects(build({...base,...opts}),error)
})

test('a mapped target file is parsed only if reachable',async()=>{
 const files={'main.js':'export default 1'}
 Object.defineProperty(files,'draft.jsx',{enumerable:true,get(){throw Error('unexpected read')}})
 const out=await build({entry:'main.js',files,imports:{'@ui/draft':'draft.jsx'}})
 assert.deepEqual(out.omitted,['draft.jsx'])
})
