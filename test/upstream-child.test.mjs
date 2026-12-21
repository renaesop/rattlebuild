import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,existsSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {runIsolated,needsIsolation,runJSIsolated} from '../scripts/upstream-child.mjs'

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

test('JS context, callback waits and child process tests are isolated without moving ordinary tests',()=>{
  assert.equal(needsIsolation(async({esbuild})=>esbuild.context({})),true)
  assert.equal(needsIsolation(async()=>new Promise(()=>{})),true)
  assert.equal(needsIsolation(async({child_process})=>child_process.spawn('node')),true)
  assert.equal(needsIsolation(async({esbuild})=>esbuild.transform('x')),false)
})

test('a JS failure, pending wait or premature exit cannot hide following assertions',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'js-runner-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const folder=join(dir,'scripts')
  mkdirSync(folder)
  writeFileSync(join(folder,'js-api-tests.js'),[
    'const assert = require("node:assert/strict")',
    'const fs = require("node:fs")',
    'const tests = {',
    '  early() { process.exit(0) },',
    '  duplicate() { process.send("complete") },',
    '  rejected() { return Promise.reject(new Error("fixture detail")) },',
    '  late() { setImmediate(() => { throw new Error("late") }) },',
    '  pending() { return new Promise(()=>{}) },',
    '  failed() { setInterval(()=>{},1000); assert.fail("private fixture detail") },',
    '  hang() { setInterval(()=>{},1000); return new Promise(()=>{}) },',
    '  success({esbuild,testDir}) {',
    '    assert.equal(typeof esbuild.transform,"function")',
    '    fs.writeFileSync(require("node:path").join(testDir,"finished"),"ok")',
    '  },',
    '}',
    'main().catch(()=>{})',
  ].join('\n'))
  const run=name=>{
    mkdirSync(join(folder,'.js-api-tests',name),{recursive:true})
    return runJSIsolated(dir,'js-api-tests','tests',name,name==='hang'?500:5000)
  }
  await assert.rejects(run('early'),/without a result/)
  await assert.rejects(run('duplicate'),/Duplicate upstream JS result/)
  await assert.rejects(run('rejected'),{message:'Upstream JS test threw or rejected'})
  await assert.rejects(run('late'),/exited/)
  await assert.rejects(run('pending'),/exited|without a result/)
  await assert.rejects(run('failed'),{message:'Upstream JS assertion failed'})
  await assert.rejects(run('hang'),/timed out/)
  await run('success')
  assert.equal(existsSync(join(folder,'.js-api-tests','success','finished')),true)
})

test('a timed-out JS watch test stops its nested process on POSIX',{skip:process.platform==='win32'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'js-watch-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const folder=join(dir,'scripts')
  mkdirSync(folder)
  const watcher = [
    'const fs = require("node:fs")',
    'const timer = setInterval(() => fs.appendFileSync("updates","x"),30)',
    'setTimeout(() => clearInterval(timer),5000)',
  ].join('\n')
  writeFileSync(join(folder,'plugin-tests.js'),[
    'const tests = {watch(){',
    '  require("node:child_process").spawn(process.execPath,["-e",' + JSON.stringify(watcher) + '])',
    '  return new Promise(()=>{})',
    '}}',
    'main().catch(()=>{})',
  ].join('\n'))
  const kill=process.kill.bind(process)
  const signals=[]
  t.mock.method(process,'kill',(pid,signal)=>{
    if(pid<0) signals.push(signal)
    return kill(pid,signal)
  })
  await assert.rejects(runJSIsolated(dir,'plugin-tests','tests','watch',1500),/timed out/)
  assert.deepEqual(signals,['SIGKILL'])
  const updates=()=>readFileSync(join(dir,'updates'),'utf8')
  const before=updates()
  assert.ok(before.length>0)
  await new Promise(resolve=>setTimeout(resolve,200))
  assert.equal(updates(),before)
})
