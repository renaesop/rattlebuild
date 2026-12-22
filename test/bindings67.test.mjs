import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'

function split(t,files,entryPoints=['left.js','right.js'],options={}) {
  const result=buildSync({files,entryPoints,bundle:true,format:'esm',splitting:true,metafile:true,
    outExtension:{'.js':'.mjs'},outdir:'out',write:false,...options})
  const dir=mkdtempSync(join(tmpdir(),'binding-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of result.outputFiles) {
    assert.match(file.path,/^\/out\/[^/]+\.mjs$/)
    writeFileSync(join(dir,file.path.slice(5)),file.contents)
  }
  const open=name=>import(pathToFileURL(join(dir,name+'.mjs')))
  return {open,...result}
}

for(const settings of [{},{minifyWhitespace:true},{minifyIdentifiers:true},{minify:true}])
test('cyclic star entries share live bindings '+JSON.stringify(settings),async t=>{
  const {open,outputFiles,metafile}=split(t,{
    'left.js':'export * from "./right";export let left=1;export function bump(){left++}',
    'right.js':'export * from "./left";export let right=8;export function dec(){right--}'
  },undefined,settings)
  const a=await open('right')
  const b=await open('left')
  a.bump()
  b.dec()
  assert.deepEqual([a.left,a.right,b.left,b.right],[2,7,2,7])
  assert.equal(a.bump,b.bump)
  assert.throws(()=>{a.left=0},TypeError)
  assert.equal(outputFiles.length,3)
  const shared=Object.values(metafile.outputs).find(x=>!x.entryPoint)
  assert.deepEqual(shared.exports,settings.minify || settings.minifyIdentifiers?['a','b','c','d']:['bump','dec','left','right'])
  assert.equal(Object.keys(shared.inputs).length,2)
  for(const label of ['left.js','right.js']) assert.ok(shared.inputs[label].bytesInOutput>0)
})

test('transitively shared declarations retain writes and one binding through aliases',async t=>{
  const {open,outputFiles,metafile}=split(t,{
    'left.js':'export {n as count} from "./base"',
    'right.js':'export {set} from "./writer"',
    'other.js':'export {inc} from "./delta";export {set} from "./writer";export {n} from "./base"',
    'writer.js':'import {inc as add} from "./delta";export function set(v){add(v)}',
    'delta.js':'import {update} from "./base";export function inc(n){update(n)}',
    'base.js':'export let n=1;export function update(v){n+=v}'
  },['left.js','right.js','other.js'])
  const left=await open('left'),right=await open('right'),other=await open('other')
  right.set(4)
  assert.equal(left.count,5)
  other.inc(9)
  assert.equal(left.count,14)
  assert.equal(other.n,14)
  assert.equal(right.set,other.set)
  assert.equal(outputFiles.length,5)
  const files=Object.values(metafile.outputs).find(x=>Object.hasOwn(x.inputs,'writer.js'))
  assert.deepEqual(Object.keys(files.inputs).sort(),['delta.js','writer.js'])
  assert.deepEqual(files.exports,['inc','set'])
})

test('two cyclic imports with an early lexical read fail before either export initializes',async t=>{
  const {open}=split(t,{
    'left.js':'import {right} from "./right";export let left=right+1',
    'right.js':'import {left} from "./left";export let right=left+1'
  })
  await assert.rejects(open('left'),ReferenceError)
  await assert.rejects(open('right'),ReferenceError)
})

test('shared scopes do not capture other modules’ globals or duplicate private locals',async t=>{
  const {open}=split(t,{
    'left.js':'export {read,inc} from "./one";export {two} from "./two"',
    'right.js':'export {read} from "./one";export {two} from "./two"',
    'one.js':'let n=1;export function inc(){n++} export function read(){return [n,typeof hidden]}',
    'two.js':'let n=4;const hidden=6;export function two(){return n+hidden}'
  })
  const a=await open('left'),b=await open('right')
  a.inc()
  assert.deepEqual(b.read(),[2,'undefined'])
  assert.equal(b.two(),10)
})

test('minified chunk aliases preserve public names, updates, and side-effect-only imports',async t=>{
  const {open,metafile,outputFiles}=split(t,{
    'left.js':'import {advance as next} from "./count";export function step(){next()}',
    'right.js':'export {value as current} from "./count"',
    'empty.js':'import "./count"',
    'count.js':'export let value=3;export function advance(){value++}'
  },['left.js','right.js','empty.js'],{minifyIdentifiers:true})
  const empty=await open('empty')
  assert.deepEqual(Object.keys(empty),[])
  const a=await open('left'),b=await open('right')
  assert.deepEqual(Object.keys(a),['step'])
  assert.deepEqual(Object.keys(b),['current'])
  a.step()
  assert.equal(b.current,4)
  const shared=Object.values(metafile.outputs).find(m=>!m.entryPoint)
  assert.deepEqual(shared.exports,['a','b'])
  assert.match(outputFiles.find(x=>x.path==='/out/empty.mjs').text,/^import "\.\/chunk-[A-Z2-7]+\.mjs";\n$/)
})

test('cyclic initializers execute dependencies first for either starting entry',async t=>{
  t.after(()=>delete globalThis.linkLog)
  for(const [first,order] of [['left',['R','L']],['right',['L','R']]]) {
    const {open}=split(t,{
      'left.js':'export * from "./right";globalThis.linkLog.push("L");export let v=2;export function next(){v++}',
      'right.js':'export * from "./left";globalThis.linkLog.push("R");export const tag="right"'
    })
    globalThis.linkLog=[]
    const a=await open(first)
    const b=await open(first==='left'?'right':'left')
    assert.deepEqual(linkLog,order)
    a.next()
    assert.equal(b.v,3)
  }
})

test('a shortened import cannot shadow a global or change a property shorthand',async t=>{
  const {open}=split(t,{
    'left.js':'import {value} from "./data";export function read(o){return [o,typeof x,{value}]}',
    'right.js':'export {value as "read out"} from "./data"',
    'data.js':'export const value=7'
  },undefined,{minifyIdentifiers:true})
  assert.deepEqual((await open('left')).read(2),[2,'undefined',{value:7}])
  assert.equal((await open('right'))['read out'],7)
})

test('shared modules can use one hashless file across two lazy imports',async t=>{
  const {open,outputFiles}=split(t,{
    'entry.js':'export function first(){return import("./first")} export function second(){return import("./second")}',
    'first.js':'import {step} from "./shared";export const result=step()',
    'second.js':'import {step} from "./shared";export const result=step()',
    'shared.js':'import {next} from "./counter";export const step=next',
    'counter.js':'let n=0;export function next(){return ++n}'
  },['entry.js'],{chunkNames:'[name]'})
  assert.deepEqual(outputFiles.map(f=>f.path).sort(),['/out/chunk.mjs','/out/entry.mjs','/out/first.mjs','/out/second.mjs'])
  const main=await open('entry')
  assert.equal((await main.second()).result,1)
  assert.equal((await main.first()).result,2)
  assert.equal((await main.second()).result,1)
})

test('unrelated shared groups still reject the same hashless output path',t=>{
  assert.throws(()=>split(t,{
    'left.js':'export {x} from "./one"',
    'right.js':'export {y} from "./two"',
    'both.js':'export {x} from "./one";export {y} from "./two"',
    'one.js':'export const x=1',
    'two.js':'export const y=2'
  },['left.js','right.js','both.js'],{chunkNames:'[name]'}),/Two output files share the same path: \/out\/chunk\.mjs/)
})
