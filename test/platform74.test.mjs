import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import http from 'node:http'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {context} from '../index.mjs'

function project(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'rb-case-')))
  const cwd=join(root,'app')
  const path=name=>join(cwd,name)
  const write=(name,text)=>{
    mkdirSync(dirname(path(name)),{recursive:true})
    writeFileSync(path(name),text)
  }
  const read=name=>readFileSync(path(name),'utf8')
  const run=(...args)=>spawnSync(process.execPath,[resolve('bin/rattlebuild.mjs'),'entry.js','--bundle',...args],
    {cwd,input:'',encoding:'utf8',timeout:10000})
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  write('probe','')
  return {path,read,write,run,insensitive:existsSync(path('PROBE'))}
}

test('import case diagnostics follow the actual volume and highlight each original literal',t=>{
  const {write,run,insensitive}=project(t)
  write('entry.js','import "./One.js"\nimport "pkg/two.js"')
  write('one.js','mark(1)')
  write('node_modules/pkg/Two.js','mark(2)')
  const result=run()
  if(!insensitive) {
    assert.equal(result.status,1)
    assert.match(result.stderr,/Could not resolve "\.\/One\.js"/)
    assert.doesNotMatch(result.stderr,/different-path-case/)
    write('One.js','mark(3)')
    write('node_modules/pkg/two.js','mark(4)')
    const exact=run()
    assert.equal(exact.status,0,exact.stderr)
    assert.equal(exact.stderr,'')
    const seen=[]
    Function('mark',exact.stdout)(n=>seen.push(n))
    assert.deepEqual(seen,[3,4])
    return
  }
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stderr,
    '▲ [WARNING] Use "one.js" instead of "One.js" to avoid issues with case-sensitive file systems [different-path-case]\n\n'+
    '    entry.js:1:7:\n      1 │ import "./One.js"\n        ╵        ~~~~~~~~~~\n\n'+
    '▲ [WARNING] Use "node_modules/pkg/Two.js" instead of "node_modules/pkg/two.js" to avoid issues with case-sensitive file systems [different-path-case]\n\n'+
    '    entry.js:2:7:\n      2 │ import "pkg/two.js"\n        ╵        ~~~~~~~~~~~~\n\n')
  const seen=[]
  Function('mark',result.stdout)(n=>seen.push(n))
  assert.deepEqual(seen,[1,2])
})

test('ignore directory spelling alone, imports inside dependencies and symlink target spellings',t=>{
  const {write,run,path,insensitive}=project(t)
  write('entry.js',insensitive?'import "./Dir/item.js";import "pkg"':'import "./dir/item.js";import "pkg"')
  write('dir/item.js','mark(1)')
  write('node_modules/pkg/index.js',insensitive?'import "./Sub.js"':'import "./sub.js"')
  write('node_modules/pkg/sub.js','mark(2)')
  if(process.platform!=='win32') {
    write('real/Alias.js','mark(3)')
    symlinkSync('real/Alias.js',path('alias.js'))
    write('entry.js',readFileSync(path('entry.js'),'utf8')+';import "./alias.js"')
  }
  for(const args of [[],['--preserve-symlinks']]) {
    const result=run(...args)
    assert.equal(result.status,0,result.stderr)
    assert.equal(result.stderr,'')
  }
})

test('case warnings respect overrides, absolute logging and output protection',t=>{
  const {path,read,write,run,insensitive}=project(t)
  write('entry.js',insensitive?'import "./ONE"':'import "./one"')
  write('one.js','mark(1)')
  write('out.js','previous')
  const quiet=run('--log-override:different-path-case=silent')
  assert.equal(quiet.status,0,quiet.stderr)
  assert.equal(quiet.stderr,'')
  const blocked=run('--outfile=one.js')
  assert.equal(blocked.status,1,blocked.stderr)
  assert.match(blocked.stderr,/Refusing to overwrite an input file/)
  assert.equal(read('one.js'),'mark(1)')
  if(!insensitive)return
  const rejected=run('--outfile=out.js','--abs-paths=log','--log-override:different-path-case=error')
  assert.equal(rejected.status,1)
  assert.ok(rejected.stderr.includes('Use '+JSON.stringify(path('one.js'))+' instead of '+JSON.stringify(path('ONE.js'))))
  assert.ok(rejected.stderr.includes(path('entry.js')+':1:7:'))
  assert.equal(read('out.js'),'previous')
})

test('a second name for the same input cannot be replaced by the output',t=>{
  const {write,read,path,run}=project(t)
  write('entry.js','import "./one.js"')
  write('one.js','mark(1)')
  linkSync(path('one.js'),path('alias.js'))
  const blocked=run('--outfile=alias.js')
  assert.equal(blocked.status,1)
  assert.match(blocked.stderr,/Refusing to overwrite an input file/)
  assert.equal(read('alias.js'),'mark(1)')
  assert.equal(read('one.js'),'mark(1)')
})

test('case lookup cannot authorize escaped links or oversized files',t=>{
  const {write,read,path,run,insensitive}=project(t)
  write('entry.js',insensitive?'import "./Large.js"':'import "./large.js"')
  write('large.js',Buffer.alloc(262145,32))
  write('out.js','previous')
  const large=run('--outfile=out.js')
  assert.equal(large.status,1)
  assert.match(large.stderr,/Input exceeds 256 KiB/)
  assert.equal(read('out.js'),'previous')
  if(process.platform==='win32')return
  write('../outside.js','mark(0)')
  symlinkSync('../outside.js',path('link.js'))
  write('entry.js',insensitive?'import "./Link.js"':'import "./link.js"')
  for(const args of [[],['--preserve-symlinks']]) {
    const escaped=run('--outfile=out.js',...args)
    assert.equal(escaped.status,1)
    assert.match(escaped.stderr,/Invalid input path/)
    assert.doesNotMatch(escaped.stderr,/outside\.js|different-path-case/)
    assert.equal(read('out.js'),'previous')
  }
})

test('IPv6 loopback accepts its bracketed authority and rejects malformed or foreign hosts before rebuilding',async t=>{
  let builds=0
  const ctx=await context({stdin:{contents:'send(7)'},outfile:'out.js',write:false,
    plugins:[{name:'count',setup(build){build.onStart(()=>{builds++})}}]})
  t.after(()=>ctx.dispose())
  let srv
  try {srv=await ctx.serve({host:'::1',port:0})}
  catch(error) {
    if(['EADDRNOTAVAIL','EAFNOSUPPORT'].includes(error.code))return t.skip('IPv6 loopback unavailable')
    throw error
  }
  assert.deepEqual(srv.hosts,['::1'])
  function get(Host) {
    return new Promise((resolve,reject)=>{
      http.get({host:'::1',port:srv.port,path:'/out.js',headers:{Host},signal:AbortSignal.timeout(5000)},res=>{
        let body=''
        res.setEncoding('utf8')
        res.on('data',part=>body+=part)
        res.on('error',reject)
        res.on('end',()=>resolve([res.statusCode,body]))
      }).on('error',reject)
    })
  }
  for(const host of ['example.invalid','[::2]','[::1]:65536','::1','[::1%1]','[','[::1].invalid']) {
    assert.deepEqual(await get(host),[403,'403 - Forbidden'])
  }
  assert.equal(builds,0)
  assert.deepEqual(await get('[::1]:'+srv.port),[200,'send(7);\n'])
  assert.equal(builds,1)
})

test('case variants share an evaluation, with separate suffixes, link names and distinct filesystem entries',t=>{
  const {write,run,path,insensitive}=project(t)
  write('one.js','mark(1)')
  if(!insensitive)write('One.js','mark(2)')
  linkSync(path('one.js'),path('hard.js'))
  let source='import "./One.js";import "./one.js";import "./one.js?q";import "./One.js?q";import "./hard.js"'
  if(process.platform!=='win32') {
    symlinkSync('one.js',path('alias.js'))
    source+=';import "./alias.js"'
  }
  write('entry.js',source)
  for(const preserve of [false,true]) {
    const result=run('--preserve-symlinks='+preserve)
    assert.equal(result.status,0,result.stderr)
    const seen=[]
    Function('mark',result.stdout)(n=>seen.push(n))
    const expected=insensitive?[1,1,1]:[2,1,1,2,1]
    if(preserve && process.platform!=='win32')expected.push(1)
    assert.deepEqual(seen,expected)
    assert.equal((result.stderr.match(/different-path-case/g)??[]).length,insensitive?2:0)
  }
})

test('entry points use the same module identity as case-variant imports',t=>{
  const {write,run,insensitive}=project(t)
  if(!insensitive)return t.skip('case-sensitive volume')
  write('entry.js','import "./ENTRY.js";mark(7)')
  for(const preserve of [false,true]) {
    const result=run('--preserve-symlinks='+preserve)
    assert.equal(result.status,0,result.stderr)
    const seen=[]
    Function('mark',result.stdout)(n=>seen.push(n))
    assert.deepEqual(seen,[7])
    assert.equal((result.stderr.match(/different-path-case/g)??[]).length,1)
  }
})

test('an entry point with mismatched case warns without an importer or source location',t=>{
  const {write,run,insensitive}=project(t)
  if(!insensitive)return t.skip('case-sensitive volume')
  write('Entry.js','mark(7)')
  const result=run()
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stderr,'▲ [WARNING] Use "Entry.js" instead of "entry.js" to avoid issues with case-sensitive file systems [different-path-case]\n\n')
  const rejected=run('--log-override:different-path-case=error')
  assert.equal(rejected.status,1)
  assert.equal(rejected.stdout,'')
  assert.match(rejected.stderr,/Use "Entry.js" instead of "entry.js"/)
})
