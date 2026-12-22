import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

const cli=resolve('bin/rattlebuild.mjs')
const icon=process.platform==='win32'?'X':'✘'
function project(t) {
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'rb-input-')))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  return cwd
}

test('CLI rejects an over-limit pipe without waiting for EOF or replacing an output',async t=>{
  const cwd=project(t)
  writeFileSync(join(cwd,'out.js'),'previous')
  const child=spawn(process.execPath,[cli,'--outfile=out.js'],{cwd,timeout:5000})
  const closed=once(child,'close')
  let stdout='',stderr=''
  child.stdout.setEncoding('utf8').on('data',data=>stdout+=data)
  child.stderr.setEncoding('utf8').on('data',data=>stderr+=data)
  // Keep the writer open. The last byte already proves the input is too large.
  child.stdin.write(Buffer.alloc(262145,32))
  assert.deepEqual(await closed,[1,null])
  assert.equal(stdout,'')
  assert.equal(stderr,icon+' [ERROR] Input exceeds 256 KiB\n\n')
  assert.equal(readFileSync(join(cwd,'out.js'),'utf8'),'previous')
})

test('CLI accepts exactly 256 KiB from a pipe or a file and preserves large outputs',t=>{
  const cwd=project(t)
  const payload='x'.repeat(262131)
  const input='/*π*/say("'+payload+'")'
  assert.equal(Buffer.byteLength(input),262144)
  const piped=spawnSync(process.execPath,[cli],{cwd,input,encoding:'utf8'})
  assert.equal(piped.status,0,piped.stderr)
  assert.equal(piped.stdout,'say("'+payload+'");\n')
  writeFileSync(join(cwd,'in.js'),input)
  const run=()=>spawnSync(process.execPath,[cli,'in.js','--outfile=out.js'],{cwd,encoding:'utf8'})
  const saved=run()
  assert.equal(saved.status,0,saved.stderr)
  assert.equal(saved.stdout,'')
  assert.equal(readFileSync(join(cwd,'out.js'),'utf8'),'say("'+payload+'");\n')
  writeFileSync(join(cwd,'in.js'),input+' ')
  const rejected=run()
  assert.equal(rejected.status,1)
  assert.equal(rejected.stderr,icon+' [ERROR] Input exceeds 256 KiB\n\n')
  assert.equal(readFileSync(join(cwd,'out.js'),'utf8'),'say("'+payload+'");\n')
})

test('CLI keeps separate JSON inputs intact and rejects reads outside the project',t=>{
  const root=project(t)
  const cwd=join(root,'app')
  mkdirSync(cwd)
  writeFileSync(join(cwd,'a.json'),'{"name":"first","active":true}')
  writeFileSync(join(cwd,'b.json'),'{"name":"second","active":false}')
  writeFileSync(join(root,'other.json'),'{"name":"outside"}')
  const output=join(cwd,'bundle.cjs')
  const run=input=>spawnSync(process.execPath,[cli,'--bundle','--format=cjs','--outfile=bundle.cjs'],{cwd,input,encoding:'utf8'})
  const built=run('export {default as first} from "./a.json"; export {default as second} from '+JSON.stringify(join(cwd,'b.json')))
  assert.equal(built.status,0,built.stderr)
  const result=createRequire(import.meta.url)(output)
  assert.deepEqual(result.first,{name:'first',active:true})
  assert.deepEqual(result.second,{name:'second',active:false})
  writeFileSync(output,'previous')
  for(const name of ['./../other.json',join(root,'other.json')]) {
    const rejected=run('export {default} from '+JSON.stringify(name))
    assert.equal(rejected.status,1)
    assert.equal(rejected.stdout,'')
    assert.equal(readFileSync(output,'utf8'),'previous')
  }
})
