import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildSync,context} from '../index.mjs'

// Python zipfile, one deflated module importing a stored module, plus an
// empty deflated module and a two-byte archive comment.
const archive=Buffer.from(
  'UEsDBBQAAAAIAAAAIlBhJspMIwAAACYAAAAMAAAAbGliL2VudHJ5Lmpzy8wtyC8qUchTSCvKz1VQ0tPPU7JOrQCLpaSmJZbmAOW0DQFQSwMEFAAAAAAAAAAiUN1xyIERAAAAEQAAAAgAAABsaWIvbi5qc2V4cG9ydCBkZWZhdWx0IDQxUEsDBBQAAAAIAAAAIlAAAAAAAgAAAAAAAAAMAAAAbGliL2VtcHR5LmpzAwBQSwECFAMUAAAACAAAACJQYSbKTCMAAAAmAAAADAAAAAAAAAAAAAAAgAEAAAAAbGliL2VudHJ5LmpzUEsBAhQDFAAAAAAAAAAiUN1xyIERAAAAEQAAAAgAAAAAAAAAAAAAAIABTQAAAGxpYi9uLmpzUEsBAhQDFAAAAAgAAAAiUAAAAAACAAAAAAAAAAwAAAAAAAAAAAAAAIABhAAAAGxpYi9lbXB0eS5qc1BLBQYAAAAAAwADAKoAAACwAAAAAgBvaw==','base64')
const source='import answer from "./a.zip/lib/entry"; import "./a.zip/lib/empty"; send(answer)'
const opts={entryPoints:['main.js'],write:false,bundle:true,format:'iife'}
const compile=(bytes=archive,entry=source)=>buildSync({...opts,files:{'main.js':entry,'a.zip':bytes}}).outputFiles[0].text
const run=text=>{
  const log=[]
  Function('send',text)((...values)=>log.push(values))
  return log
}
function project(t){
  const dir=mkdtempSync(join(tmpdir(),'rb-archive-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cwd=join(dir,'app')
  mkdirSync(cwd)
  writeFileSync(join(cwd,'main.js'),source)
  const file=join(cwd,'a.zip')
  const cli=(...args)=>spawnSync(process.execPath,[fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url)),'main.js','--bundle',...args],{cwd,encoding:'utf8'})
  return {dir,cwd,file,cli}
}

test('stored and deflated modules resolve relative imports on disk, from memory and in the CLI',t=>{
  const {cwd,file,cli}=project(t)
  writeFileSync(file,archive)
  assert.deepEqual(run(compile()),[[42]])
  const text=buildSync({...opts,absWorkingDir:cwd}).outputFiles[0].text
  assert.deepEqual(run(text),[[42]])
  const result=cli()
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(run(result.stdout),[[42]])
  assert.throws(()=>buildSync({...opts,absWorkingDir:cwd,files:{'main.js':source}}),/resolve|Missing/)
})

test('virtual ZIP members share bytes while keeping peer-specific module names',()=>{
  const text=compile(archive,'import a from "./a.zip/lib/n"; import b from "./a.zip/__virtual__/peer/0/lib/n"; import c from "./a.zip/alias/$$virtual/ref/1/lib/n";send(a,b,c)')
  assert.deepEqual(run(text),[[41,41,41]])
  assert.ok(text.includes('// a.zip/__virtual__/peer/0/lib/n.js'))
  assert.ok(text.includes('// a.zip/alias/$$virtual/ref/1/lib/n.js'))
})

test('invalid ZIP metadata and corrupted members fail closed',()=>{
  for(const mutate of [
    a=>a.subarray(0,-2),
    a=>{a[120]^=1},
    a=>{a[30]=47},
    a=>{a[176+8]|=1},
    a=>{a.writeUInt32LE(262145,176+24)},
    a=>{a.writeUInt32LE(3,22);a.writeUInt32LE(3,176+24)},
    a=>{a.writeUInt32LE(999999,176+42)},
    a=>{a.write('../escape.js',30);a.write('../escape.js',176+46)},
  ]){
    const bytes=Buffer.from(archive)
    assert.throws(()=>compile(mutate(bytes)??bytes),/ZIP/)
  }
})

test('CLI rejects external archive links and protects both the input and existing output on failure',t=>{
  const {dir,cwd,file,cli}=project(t)
  writeFileSync(join(dir,'external.zip'),archive)
  symlinkSync('../external.zip',file)
  const out=join(cwd,'result.js')
  writeFileSync(out,'original')
  assert.equal(cli('--outfile=result.js').status,1)
  rmSync(file)
  writeFileSync(file,archive)
  assert.equal(cli('--outfile=a.zip').status,1)
  assert.deepEqual(readFileSync(file),archive)
  writeFileSync(file,archive.subarray(0,42))
  const invalid=cli('--outfile=result.js')
  assert.equal(invalid.status,1)
  assert.match(invalid.stderr,/ZIP/)
  assert.equal(readFileSync(out,'utf8'),'original')
})

test('rebuilds replace the archive index after a failed read and preserve real .zip directories',async t=>{
  const {file,cwd}=project(t)
  writeFileSync(file,archive)
  const ctx=await context({...opts,absWorkingDir:cwd})
  t.after(()=>ctx.dispose())
  assert.deepEqual(run((await ctx.rebuild()).outputFiles[0].text),[[42]])
  writeFileSync(file,archive.subarray(0,83))
  await assert.rejects(ctx.rebuild(),/ZIP/)
  rmSync(file)
  mkdirSync(join(file,'lib'),{recursive:true})
  writeFileSync(join(file,'lib/entry.js'),'export default 24')
  writeFileSync(join(file,'lib/empty.js'),'')
  assert.deepEqual(run((await ctx.rebuild()).outputFiles[0].text),[[24]])
})

test('plain record arguments need no strict marker but methods and writes still run strictly',()=>{
  const text=compile(archive,'import n from "./a.zip/lib/n"; send({n, nested:{n}})')
  assert.doesNotMatch(text,/use strict/)
  assert.deepEqual(run(text),[[{n:41,nested:{n:41}}]])
  const methods=compile(archive,'import n from "./a.zip/lib/n"; send({n,read(){return this}})')
  const read=run(methods)[0][0].read
  assert.equal(read(),undefined)
  const write=compile(archive,'import n from "./a.zip/lib/n";send({value:(obj.x=n)})')
  assert.throws(()=>Function('obj','send',write)(Object.freeze({x:0}),()=>{}),TypeError)
})

test('a virtual working directory under a real .zip directory cannot trigger ancestor reads',()=>{
  const requests=[]
  const result=buildSync({...opts,absWorkingDir:join(tmpdir(),'parent.zip','project'),files:{'main.js':source},
    readFile(name){
      requests.push(name)
      if(name==='a.zip')return archive
    }})
  assert.deepEqual(run(result.outputFiles[0].text),[[42]])
  assert.equal(requests.filter(x=>x==='a.zip').length,1)
  assert.equal(requests.some(x=>x.startsWith('../') || x.includes('a.zip/')),false)
})
