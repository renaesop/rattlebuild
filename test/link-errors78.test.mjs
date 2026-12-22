import assert from 'node:assert/strict'
import {test} from 'node:test'
import {buildSync, printBundle} from '../index.mjs'

function bundle(entry,dep,extra={},emit=buildSync,options={}) {
  return emit({files:{'main.js':entry,'menu.js':dep,...extra},entryPoints:['main.js'],
    bundle:true,format:'esm',write:false,...options})
}

test('namespace suggestions point to the declaring token through export stars and explicit aliases',()=>{
  for(const emit of [buildSync,printBundle]) for(const [dep,file,line,column,length] of [
    ['export const button=1','menu.js',1,13,6],
    ['export * from "./leaf"','leaf.js',2,13,6],
    ['export {ok as button} from "./leaf"','menu.js',1,8,2],
  ]){
    const files={'leaf.js':'// label\nexport const button=1, ok=2'}
    const result=bundle('import * as all from "./menu";\nshow(all.buton,all.buton)',dep,files,emit)
    assert.equal(result.warnings.length,1)
    const [w]=result.warnings
    assert.equal(w.location.suggestion,'button')
    assert.equal(w.location.column,9)
    assert.deepEqual(w.notes.map(n=>[n.text,n.location.file,n.location.line,n.location.column,n.location.length]),
      [['Did you mean to import "button" instead?',file,line,column,length]])
    assert.throws(()=>bundle('import {buton} from "./menu";show(buton)',dep,files,emit),e=>{
      assert.equal(e.errors[0].notes[0].location.file,file)
      return true
    })
  }
})

test('a forwarded invalid export is diagnosed at its source for each separate import binding',()=>{
  const files={'leaf.js':'export const x=1'}
  const relay='export {wrong as publicName} from "./leaf"'
  for(const [entry,dep,count] of [
    ['import * as ns from "./menu";use(ns,ns.publicName,ns.publicName)',relay,2],
    ['import {publicName as x} from "./menu";export {x}',relay,2],
    ['import "./menu"',relay,1],
    ['import * as ns from "./menu";use(ns.publicName)','export * from "./barrel"',2],
    ['import * as ns from "./menu";use(ns.publicName)','export * from "./barrel";export const publicName=5',1],
    ['import * as ns from "./menu";use(ns.publicName)','export {publicName} from "./barrel"',3],
  ]) {
    assert.throws(()=>bundle(entry,dep,{...files,'barrel.js':relay}),e=>{
      assert.equal(e.errors.length,count,entry)
      assert.deepEqual(e.warnings,[])
      for(const error of e.errors) {
        assert.equal(error.location.file,dep===relay?'menu.js':'barrel.js')
        assert.equal(error.location.column,8)
        assert.equal(error.text,'No matching export in "leaf.js" for import "wrong"')
      }
      return true
    })
  }
})

test('explicit empty exports differ from imports, import.meta and modules inferred by the file extension',async()=>{
  const entry='import * as ns from "./menu"; use(ns.key)'
  for(const dep of ['import.meta','import "./leaf"','/* export {} */ import.meta','const s="export {}";import.meta']){
    const result=bundle(entry,dep,{'leaf.js':'export {}'})
    assert.equal(result.warnings[0].text,'Import "key" will always be undefined because the file "menu.js" has no exports')
    const named=bundle('import {key} from "./menu"; export const result=key',dep,{'leaf.js':'export {}'})
    assert.equal(named.warnings[0].text,'Import "key" will always be undefined because the file "menu.js" has no exports')
    const executed=await import('data:text/javascript,'+encodeURIComponent(named.outputFiles[0].text))
    assert.equal(executed.result,undefined)
  }
  for(const dep of ['export {}','export * from "./leaf"']){
    const result=bundle(entry,dep,{'leaf.js':'export {}'})
    assert.equal(result.warnings[0].text,'Import "key" will always be undefined because there is no matching export in "menu.js"')
    assert.throws(()=>bundle('import {key} from "./menu";use(key)',dep,{'leaf.js':'export {}'}),/No matching export/)
  }
  const result=bundle('import * as ns from "./empty.mjs"; use(ns.default,ns.key)','',{'empty.mjs':''})
  assert.deepEqual(result.warnings.map(m=>m.text),[
    'Import "default" will always be undefined because there is no matching export in "empty.mjs"',
    'Import "key" will always be undefined because the file "empty.mjs" has no exports',
  ])
})

test('star conflicts disappear from a namespace without dropping live neighbors',()=>{
  const files={'a.js':'export const left=1;export const both=2','b.js':'export const right=3;export const both=4'}
  const dep='export * from "./a"; export * from "./b"'
  const result=bundle('import * as ns from "./menu"; record(ns.left,ns.both,ns.right)',dep,files)
  assert.equal(result.outputFiles[0].text,'// a.js\nvar left = 1;\n\n// b.js\nvar right = 3;\n\n// main.js\nrecord(left, void 0, right);\n')
  const events=[]
  Function('record',result.outputFiles[0].text)((...args)=>events.push(args))
  const grouped=bundle('import * as ns from "./menu";record(ns.left,ns.both,ns.right)',dep,
    {'a.js':'export const left=1, both=2','b.js':'export const right=3, both=4'})
  Function('record',grouped.outputFiles[0].text)((...args)=>events.push(args))
  assert.deepEqual(events,[[1,undefined,3],[1,undefined,3]])
  assert.deepEqual(result.warnings[0].notes.map(n=>n.location.file),['a.js','b.js'])
  assert.throws(()=>bundle('import {both} from "./menu"; record(both)',dep,files),/Ambiguous/)
})
