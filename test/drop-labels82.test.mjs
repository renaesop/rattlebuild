import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {transformSync,transform,build,buildSync,context} from '../index.mjs'

const opts={dropLabels:['TRACE','演示']}
const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))

test('dropLabels only removes labeled statements, including escaped and nested labels',()=>{
  const source=String.raw`
    const data={TRACE:"TRACE: keep", 演示:5}
    TRACE: { throw new Error("unreachable") }
    \u0054RACE: alert(1)
    演示: while (true) { break 演示 }
    const TRACE=4
    keep: for(let i=0; i<2; i++) {
      TRACE: {continue keep}
      data.演示++
    }
    return [data.TRACE,data.演示,TRACE]
  `
  for(const minify of [false,true]){
    const {code}=transformSync(source,{...opts,minify})
    assert.doesNotMatch(code,/alert|unreachable/)
    assert.deepEqual(Function(code)(),['TRACE: keep',7,4])
  }
})

test('nested labels, if arms, ASI and directive prologues retain statement boundaries',()=>{
  const source=`
    TRACE: skip()
    "use strict";
    if (check()) TRACE: skip(); else hit(1)
    if (!check()) TRACE: skip(); else hit(2)
    outer: TRACE: skip()
    for(let i=0;i<2;i++) TRACE: skip()
    hit(3)
    TRACE: skip()
    ;(function(){hit(4)})()
    return this===undefined
  `
  for(const minify of [false,true]){
    let calls=0,seen=[]
    const {code}=transformSync(source,{...opts,minify})
    assert.equal(Function('check','hit',code)(()=>++calls===1,x=>seen.push(x)),false)
    assert.equal(calls,2)
    assert.deepEqual(seen,[3,4])
  }
  assert.equal(transformSync('if (test()) TRACE: skip(); else keep()',opts).code,'if (test()) ;\nelse keep();\n')
})

test('validation precedes label removal and active labels do not cross function boundaries',()=>{
  for(const invalid of ['TRACE: {TRACE: bad()}', 'TRACE:{continue TRACE}', 'TRACE: {const x = ;}',
    'TRACE: while (true){function f(){break TRACE}}','TRACE:{let x;let x;}']) {
    assert.throws(()=>transformSync(invalid,opts),undefined,invalid)
  }
  assert.equal(transformSync('with (record) TRACE: run();',opts).code,'with (record) ;\n')
})

test('removed requires and dynamic imports never reach build hooks or the module graph',async()=>{
  const observed=[]
  const result=await build({...opts,stdin:{contents:`
    TRACE: {require('never-1'); import('never-2')}
    function run(){if (condition) TRACE: require('never-3'); return 4}
    module.exports=run
  `},bundle:true,format:'cjs',write:false,metafile:true,plugins:[{
    name:'watch',setup(api){api.onResolve({filter:/^never/},args=>{
      observed.push(args.path)
      throw new Error('removed import reached resolution')
    })}
  }]})
  assert.deepEqual(observed,[])
  assert.deepEqual(Object.keys(result.metafile.inputs),['<stdin>'])
  const module={exports:{}}
  Function('module','condition',result.outputFiles[0].text)(module,true)
  assert.equal(module.exports(),4)
  assert.throws(()=>buildSync({...opts,stdin:{contents:'KEEP: require("not-present")'},bundle:true,write:false}),/Could not resolve/)
})

test('dropLabels composes with definitions, injected exports and both drop modes',()=>{
  const files={
    'app.ts':'TRACE:{unavailable()} console.log(mark()); debugger; export const result:number=key+EXTRA',
    'dep.js':'export let key=8',
  }
  const {outputFiles}=buildSync({files,entryPoints:['app.ts'],inject:['./dep.js'],...opts,define:{EXTRA:'2'},
    drop:['debugger','console'],bundle:true,format:'cjs',write:false})
  const module={exports:{}}
  Function('module',outputFiles[0].text)(module)
  assert.equal(module.exports.result,10)
  assert.doesNotMatch(outputFiles[0].text,/unavailable|debugger|mark\(/)
})

test('dropLabels validates inputs and snapshots mutable option arrays',async()=>{
  const source='TRACE: ignored(); KEEP: kept()'
  for(const dropLabels of [null,'TRACE',[null],['TRACE,KEEP'],['TRACE\0KEEP'],[1]]) {
    assert.throws(()=>transformSync(source,{dropLabels}),/drop.?label/i)
    assert.throws(()=>buildSync({stdin:{contents:source},write:false,dropLabels}),/drop.?label/i)
  }
  const names=['TRACE']
  const pending=transform(source,{dropLabels:names})
  names[0]='KEEP'
  assert.equal((await pending).code,'KEEP: kept();\n')
  const ctx=await context({stdin:{contents:source},write:false,dropLabels:names})
  try {
    names[0]='TRACE'
    for(let i=0;i<2;i++) assert.equal((await ctx.rebuild()).outputFiles[0].text,'TRACE: ignored();\n')
  } finally {await ctx.dispose()}
})

test('CLI parses comma-separated labels, empty values and repeated flags',()=>{
  const emit=(...args)=>execFileSync(process.execPath,[cli,...args],{
    encoding:'utf8',input:'TRACE: a(); DEBUG: b(); LIVE: c();',
  })
  assert.equal(emit('--drop-labels=TRACE,DEBUG'),'LIVE: c();\n')
  assert.equal(emit('--drop-labels=TRACE','--drop-labels=DEBUG'),'TRACE: a();\nLIVE: c();\n')
  assert.equal(emit('--drop-labels='),'TRACE: a();\nDEBUG: b();\nLIVE: c();\n')
})

test('discarded JSX cannot trigger an automatic runtime import or eager plugin resolution',async()=>{
  const contents='TRACE: { const debug = <Missing/>; record(debug) } keep()'
  const observed=[]
  const result=await build({...opts,stdin:{contents,loader:'jsx'},jsx:'automatic',bundle:true,write:false,
    plugins:[{name:'runtime',setup(api){api.onResolve({filter:/.*/},args=>{
      observed.push(args.path)
      return {path:args.path,external:true}
    })}}]})
  assert.deepEqual(observed,[])
  assert.doesNotMatch(result.outputFiles[0].text,/jsx-runtime|Missing/)
  const live='TRACE: <A/>; keep(<B/>)'
  assert.equal(transformSync(live,{...opts,loader:'jsx',jsx:'preserve'}).code,'keep(<B />);\n')
  const {code}=transformSync(live,{...opts,loader:'tsx',jsx:'automatic'})
  assert.match(code,/jsx-runtime/)
  assert.doesNotMatch(code,/\bA\b/)
  assert.match(code,/\bB\b/)
})

test('TSX runtime definitions still lower before dead JSX helpers are pruned',()=>{
  const options={...opts,loader:'tsx',jsx:'automatic'}
  const {code}=transformSync('enum Flag { A, B } TRACE: <A/>; return Flag.B',options)
  assert.doesNotMatch(code,/jsx-runtime/)
  assert.equal(Function(code)(),1)
  const mixed=transformSync('TRACE: <X {...props} key="x"/>; keep(<B/>)',options).code
  assert.match(mixed,/jsx-runtime/)
  assert.doesNotMatch(mixed,/createElement/)
})
