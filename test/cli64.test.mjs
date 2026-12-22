import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as pause} from 'node:timers/promises'

const cli=resolve('bin/rattlebuild.mjs')
const icon=process.platform==='win32'?'X':'✘'
function project(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'rb-cli-')))
  const cwd=join(root,'work')
  mkdirSync(cwd)
  const path=name=>join(cwd,name)
  const write=(name,text)=>writeFileSync(path(name),text)
  const read=name=>readFileSync(path(name),'utf8')
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd,input:'',encoding:'utf8',timeout:8000})
  const children=[]
  t.after(async()=>{
    for(const {proc,closed} of children) {
      if(proc.exitCode===null) proc.kill()
      await closed
    }
    rmSync(root,{recursive:true,force:true})
  })
  function watch(...args) {
    const proc=spawn(process.execPath,[cli,...args],{cwd,timeout:15000})
    const closed=new Promise(resolve=>proc.once('close',resolve))
    children.push({proc,closed})
    let stdout='',stderr=''
    proc.stdout.setEncoding('utf8').on('data',data=>stdout+=data)
    proc.stderr.setEncoding('utf8').on('data',data=>stderr+=data)
    async function waitFor(marker,count) {
      for(let i=0;i<300;i++) {
        if(stderr.split(marker).length>count) return {stdout,stderr}
        if(proc.exitCode!==null) break
        await pause(20)
      }
      assert.fail('watch did not report completion: '+stderr)
    }
    return {proc,closed,finished:count=>waitFor('[watch] build finished',count),
      started:count=>waitFor('[watch] build started',count)}
  }
  return {path,run,write,read,watch}
}

test('[dir] starts a path component even when adjacent to a placeholder',async t=>{
  const {write,run,path}=project(t)
  write('package.json','{"type":"module"}')
  mkdirSync(path('src/nested'),{recursive:true})
  write('base.js','export const n=4')
  write('src/nested/main.js','import {n} from "../../base.js"; export const result=n+2')
  const build=run('base.js','src/nested/main.js','--outbase=.','--bundle','--splitting','--format=esm',
    '--entry-names=[name][dir]x','--outdir=dist')
  assert.equal(build.status,0,build.stderr)
  assert.equal((await import(pathToFileURL(path('dist/base/x.js')))).n,4)
  assert.equal((await import(pathToFileURL(path('dist/main/src/nestedx.js')))).result,6)
  for(const pattern of ['[dir]../bad','/[name]','[dir]/../bad']) {
    assert.equal(run('base.js','--outdir=dist','--entry-names='+pattern).status,1)
    assert.equal(existsSync(path('bad.js')),false)
  }
})

test('CLI without a metafile preserves raw bytes, diagnostics and final line breaks',t=>{
  const {write,read,run,path}=project(t)
  write('raw.js',Uint8Array.of(10,0,255,1))
  write('entry.ts','import file from "./raw.js"; use(file)')
  const asset=run('entry.ts','--bundle','--loader:.js=file','--asset-names=bytes/[name]','--outdir=out')
  assert.equal(asset.status,0,asset.stderr)
  assert.deepEqual([...readFileSync(path('out/bytes/raw.js'))],[10,0,255,1])
  assert.match(read('out/entry.js'),/\.\/bytes\/raw\.js/)
  write('entry.ts','let id: number=42')
  assert.equal(run('entry.ts','--minify-whitespace').stdout,'let id=42;\n')
  const previous=read('out/entry.js')
  write('entry.ts','import "./absent"')
  const failure=run('entry.ts','--bundle','--outdir=out')
  assert.equal(failure.status,1)
  assert.equal(failure.stderr,icon+' [ERROR] Could not resolve "./absent"\n\n    entry.ts:1:7:\n      1 │ import "./absent"\n        ╵        ~~~~~~~~~~\n\n')
  assert.equal(read('out/entry.js'),previous)
})

test('unsupported WebAssembly CLI serve mode fails before reading files or writing outputs',t=>{
  const {path,run}=project(t)
  for(const arg of ['--serve','--serve=3000','--servedir=.']) {
    const result=run('missing.js','--outfile=out.js',arg)
    assert.equal(result.status,1)
    assert.equal(result.stderr,icon+' [ERROR] The "serve" API is not supported when using WebAssembly\n\n')
    assert.equal(existsSync(path('out.js')),false)
  }
})

test('watch mode tracks imported files, watches missing inputs and recovers after a failed build',async t=>{
  const {path,watch,write,read}=project(t)
  write('entry.js','import "./dep.js"')
  const {proc,finished}=watch('entry.js','--watch=forever','--bundle','--metafile=meta.json','--outdir=dist')
  proc.stdin.end()
  assert.match((await finished(1)).stderr,/Could not resolve "\.\/dep\.js"/)
  write('dep.js','emit(23)')
  await finished(2)
  const prev=read('dist/entry.js'),meta=read('meta.json')
  assert.match(prev,/emit\(23\)/)
  assert.equal(JSON.parse(meta).inputs['dep.js'].bytes,8)
  write('new.js','import "./another"')
  renameSync(path('new.js'),path('dep.js'))
  assert.match((await finished(3)).stderr,/Could not resolve "\.\/another"/)
  assert.equal(read('dist/entry.js'),prev)
  assert.equal(read('meta.json'),meta)
  write('another.js','emit(456)')
  await finished(4)
  assert.match(read('dist/entry.js'),/emit\(456\)/)
  assert.equal(JSON.parse(read('meta.json')).inputs['another.js'].bytes,9)
})

test('watch stops on stdin close and preserves cache choices between builds',async t=>{
  const {read,watch,write}=project(t)
  write('in.js','use(o.alpha,o.fixed)')
  write('props.json','{"alpha":"old","fixed":false}')
  const {proc,closed,finished}=watch('--watch','in.js','--mangle-props=.','--mangle-cache=props.json')
  const first=await finished(1)
  assert.equal(first.stderr,'[watch] build finished, watching for changes...\n')
  write('in.js','use(o.beta,o.fixed)')
  const next=await finished(2)
  assert.equal(next.stdout,'use(o.old, o.fixed);\nuse(o.a, o.fixed);\n')
  assert.equal(next.stderr,first.stderr+'[watch] build started (change: "in.js")\n[watch] build finished\n')
  assert.deepEqual(JSON.parse(read('props.json')),{alpha:'old',fixed:false,beta:'a'})
  proc.stdin.end()
  assert.equal(await closed,0)
})

test('mangle cache reads and writes stay inside the project and cannot corrupt inputs or outputs',t=>{
  const {path,write,read,run}=project(t)
  write('entry.js','use(o.name)')
  write('dist.js','old output')
  write('../other.json','{}')
  symlinkSync(path('../other.json'),path('link.json'))
  write('broken.json','not json')
  write('wrong.json','{"name":true}')
  for(const name of ['../other.json','link.json','broken.json','wrong.json']) {
    const result=run('entry.js','--outfile=dist.js','--mangle-props=.','--mangle-cache='+name)
    assert.equal(result.status,1,name)
    assert.equal(read('dist.js'),'old output')
  }
  write('input.json','{}')
  assert.equal(run('input.json','--outfile=dist.js','--mangle-cache=input.json').status,1)
  assert.equal(read('dist.js'),'old output')
  assert.equal(read('input.json'),'{}')
  assert.equal(read('../other.json'),'{}')
  assert.equal(read('broken.json'),'not json')
  assert.equal(read('wrong.json'),'{"name":true}')
})

test('Node sees only public bindings in CommonJS conversion with a default value',async t=>{
  const {path,read,run,write}=project(t)
  write('lib.js','export let count=8; export {count as case}; export default 7; export function step(){count++}')
  for(const [name,flags] of [
    ['basic',[]],['compact',['--minify']],['metadata',['--metafile=meta.json']]
  ]) {
    const file=name+'.cjs'
    const result=run('lib.js','--format=cjs','--platform=node','--outfile='+file,...flags)
    assert.equal(result.status,0,result.stderr)
    const api=await import(pathToFileURL(path(file)))
    assert.deepEqual([api.count,api.case,api.default.default],[8,8,7])
    api.step()
    assert.deepEqual([api.count,api.default.count,api.default.case],[8,9,9])
    assert.equal(read(file).match(/0\s*&&\s*\(module\.exports/g)?.length,1)
  }
  const mapped=run('lib.js','--format=cjs','--platform=node','--sourcemap')
  assert.equal(mapped.status,1)
  assert.match(mapped.stderr,/Cannot preserve source positions across module format conversion/)
  write('lib.js','export const count=10')
  for(const args of [['--platform=node'],['--format=esm','--platform=node'],['--format=cjs','--platform=browser']]) {
    const result=run('lib.js',...args)
    assert.equal(result.status,0,result.stderr)
    assert.doesNotMatch(result.stdout,/Annotate the CommonJS/)
  }
})

test('Node star annotations keep external paths and never load them while building',async t=>{
  const {path,run,write}=project(t)
  write('entry.js','export * from "./outside.cjs";export * from "./extra.cjs";')
  const result=run('entry.js','--format=cjs','--platform=node','--outfile=out.cjs')
  assert.equal(result.status,0,result.stderr)
  write('outside.cjs','exports.greet=()=>42')
  write('extra.cjs','exports.value=8')
  const api=await import(pathToFileURL(path('out.cjs')))
  assert.equal(api.greet(),42)
  assert.equal(api.value,8)
})

test('watch waits for truncated files and cancels pending publication on stdin close',async t=>{
  const {read,write,watch}=project(t)
  write('in.txt','published')
  const {proc,started,finished,closed}=watch('--watch','in.txt','--loader:.txt=copy','--outdir=out')
  await finished(1)
  write('in.txt','')
  await started(1)
  await pause(30)
  assert.equal(read('out/in.txt'),'published')
  write('in.txt','replacement')
  await finished(2)
  assert.equal(read('out/in.txt'),'replacement')
  write('in.txt','')
  await finished(3)
  assert.equal(read('out/in.txt'),'')
  write('in.txt','last')
  await finished(4)
  write('in.txt','')
  await started(5)
  proc.stdin.end()
  assert.equal(await closed,0)
  assert.equal(read('out/in.txt'),'last')
})

test('watch validates symlink targets after a replacement and recovers in the same process',async t=>{
  const {read,write,watch,path}=project(t)
  write('in.js','source(1)')
  write('../other.js','outside(2)')
  const {finished}=watch('--watch=forever','in.js','--outdir=out')
  await finished(1)
  symlinkSync(path('../other.js'),path('next.js'))
  renameSync(path('next.js'),path('in.js'))
  assert.match((await finished(2)).stderr,/Invalid input path/)
  assert.equal(read('out/in.js'),'source(1);\n')
  write('next.js','source(3)')
  renameSync(path('next.js'),path('in.js'))
  await finished(3)
  assert.equal(read('out/in.js'),'source(3);\n')
  assert.equal(read('../other.js'),'outside(2)')
})
