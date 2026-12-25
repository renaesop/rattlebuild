import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import http from 'node:http'
import {once} from 'node:events'
import {context,buildSync} from '../index.mjs'

const host='127.0.0.1'
async function project(t,options={}) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'project-')))
  let ctx
  t.after(async()=>{
    try{await ctx?.dispose()}finally{fs.rmSync(dir,{recursive:true,force:true})}
  })
  const put=(name,text)=>{
    const dest=path.join(dir,name)
    fs.mkdirSync(path.dirname(dest),{recursive:true})
    fs.writeFileSync(dest,text)
  }
  ctx=await context({absWorkingDir:dir,...options})
  return {dir,put,ctx}
}
function request({port},url,headers={},method='GET') {
  return new Promise((resolve,reject)=>{
    const req=http.request({host,port,path:url,headers,method},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('error',reject)
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}))
    })
    req.on('error',reject)
    req.end()
  })
}

test('serve overlays freshly built files, reports diagnostics to plugins and recovers',async t=>{
  const log=[],ends=[]
  const {ctx,put,dir}=await project(t,{entryPoints:['app.ts'],outfile:'www/out/app.js',write:false,
    plugins:[{name:'record',setup(b){b.onEnd(r=>{ends.push([r.errors.length,r.outputFiles.length])})}}]})
  put('app.ts','console.log(1')
  put('www/out/app.js','stale')
  put('www/index.html','home')
  const srv=await ctx.serve({host,port:0,servedir:'www',onRequest:r=>log.push(r)})
  assert.deepEqual(srv.hosts,[host])
  assert.equal((await request(srv,'/out/app.js')).status,503)
  put('app.ts','const n:number=42')
  const ok=await request(srv,'/out/app.js?x=1')
  assert.equal(ok.status,200)
  assert.equal(ok.body,'const n = 42;\n')
  assert.deepEqual(ends,[[1,0],[0,1]])
  assert.equal(fs.readFileSync(path.join(dir,'www/out/app.js'),'utf8'),'stale')
  assert.equal((await request(srv,'/out/app.js',{},'HEAD')).body,'')
  assert.equal((await request(srv,'/')).body,'home')
  assert.equal((await request(srv,'/outapp.js')).body,'404 - Not Found')
  assert.deepEqual(log.map(r=>[r.method,r.path,r.status]),[
    ['GET','/out/app.js',503],['GET','/out/app.js',200],['HEAD','/out/app.js',200],['GET','/',200],['GET','/outapp.js',404]])
  assert.ok(log.every(r=>typeof r.remoteAddress==='string'&&Number.isInteger(r.timeInMS)))
})

test('host and path checks run before rebuilding or reading, and follow the current directory identity',async t=>{
  let count=0
  const {ctx,dir,put}=await project(t,{plugins:[{name:'count',setup(b){b.onStart(()=>{count++})}}]})
  put('public/file','public')
  put('private/file','private')
  const srv=await ctx.serve({host,port:0,servedir:'public'})
  for(const value of ['unknown.invalid','localhost.invalid:80','[','[::2]:8000']) {
    assert.equal((await request(srv,'/file',{Host:value})).status,403)
  }
  for(const url of ['/a%5cb','/%2e%2e/file','/bad%00','/a%yy','/..\\file']) assert.equal((await request(srv,url)).status,400)
  assert.equal(count,0)
  assert.equal((await request(srv,'/file')).body,'public')
  if(process.platform!=='win32'){
    fs.symlinkSync('../private',path.join(dir,'public','link'))
    assert.equal((await request(srv,'/link/file')).status,404)
    fs.renameSync(path.join(dir,'public'),path.join(dir,'old'))
    fs.symlinkSync('private',path.join(dir,'public'))
    assert.equal((await request(srv,'/file')).status,404)
  }
})

test('directory redirects, fallback, byte ranges and explicit CORS origins',async t=>{
  const {ctx,put}=await project(t)
  put('www/site/index.html','index')
  put('www/file.txt','hello world')
  put('fallback.html','fallback')
  const cors={origin:['https://*.example.org','http://exact.example']}
  const srv=await ctx.serve({port:0,servedir:'www',fallback:'fallback.html',cors})
  cors.origin.push('*')
  const redirect=await request(srv,'//site')
  assert.equal(redirect.status,302)
  assert.equal(redirect.headers.location,'/site/')
  assert.equal((await request(srv,'/site/?x=1')).body,'index')
  assert.equal((await request(srv,'/missing')).body,'fallback')
  const response=await request(srv,'/file.txt',{Range:'bytes=1-4',Origin:'https://a.example.org'})
  assert.equal(response.status,206)
  assert.equal(response.body,'ello')
  assert.equal(response.headers['content-range'],'bytes 1-4/11')
  assert.equal(response.headers['content-length'],'4')
  assert.equal(response.headers['access-control-allow-origin'],'https://a.example.org')
  assert.equal((await request(srv,'/file.txt',{Range:'bytes=-5'})).body,'world')
  assert.equal((await request(srv,'/file.txt',{Range:'bytes=12-'})).status,416)
  for(const origin of ['https://example.org','https://a.example.org.invalid','http://a.example.org','null']) {
    assert.equal((await request(srv,'/file.txt',{Origin:origin})).headers['access-control-allow-origin'],undefined)
  }
})

test('serve initialization can fail and retry, cannot race itself or outlive dispose',async t=>{
  const {ctx,put}=await project(t,{entryPoints:['src.js'],outfile:'out/b.js',write:false})
  put('src.js','foo()')
  await assert.rejects(ctx.serve({servedir:'www'}),{message:'Output directory "out" must be contained in serve directory "www"'})
  await assert.rejects(ctx.serve({keyfile:'only.key'}),/certfile/)
  const first=ctx.serve({host,port:0})
  await assert.rejects(ctx.serve({host,port:0}),{message:'Serve mode has already been enabled'})
  const srv=await first
  assert.equal((await request(srv,'/b.js')).body,'foo();\n')
  await Promise.all([ctx.dispose(),ctx.dispose()])
  await assert.rejects(request(srv,'/b.js'))
  await assert.rejects(ctx.serve(),/Cannot serve/)
  const second=(await project(t)).ctx
  const late=second.serve({port:0})
  await Promise.all([assert.rejects(late,/Cannot serve/),second.dispose()])
})

test('copy entry points keep original bytes, extension, and entry path',()=>{
  const files={'src/app.ts':'console.log(42)','src/view/index.html':Uint8Array.of(0,255,1)}
  const out=buildSync({files,loader:{'.html':'copy'},entryPoints:Object.keys(files),outdir:'out',write:false,bundle:false})
  assert.deepEqual(out.outputFiles.map(file=>file.path),['/out/app.js','/out/view/index.html'])
  assert.deepEqual([...out.outputFiles[1].contents],[0,255,1])
})

test('live reload tracks emitted content across failed builds and shuts down on dispose',{timeout:6000},async t=>{
  const {ctx,put}=await project(t,{entryPoints:['a.js'],bundle:true,write:false,outdir:'out',publicPath:'/static'})
  const srv=await ctx.serve({host,port:0})
  const req=http.get({host,port:srv.port,path:'/esbuild',headers:{Accept:'text/event-stream'}})
  const [res]=await once(req,'response')
  assert.equal(res.statusCode,200)
  const stream=res[Symbol.asyncIterator]()
  async function next() {
    let text=''
    while(!text.includes('data: ')||!text.endsWith('\n\n'))text+=(await stream.next()).value
    return text.slice(text.indexOf('event:'))
  }
  await assert.rejects(ctx.rebuild())
  put('a.js','foo()')
  await ctx.rebuild()
  assert.equal(await next(),'event: change\ndata: {"added":["/static/a.js"],"removed":[],"updated":[]}\n\n')
  await ctx.rebuild()
  put('a.css','')
  put('a.js','import "./a.css";foo()')
  await ctx.rebuild()
  assert.equal(await next(),'event: change\ndata: {"added":["/static/a.css"],"removed":[],"updated":[]}\n\n')
  put('a.js','bar()')
  await ctx.rebuild()
  assert.equal(await next(),'event: change\ndata: {"added":[],"removed":["/static/a.css"],"updated":["/static/a.js"]}\n\n')
  const closed=once(res,'close')
  const end=stream.next()
  await ctx.dispose()
  assert.equal((await end).done,true)
  await closed
})

test('a disk watcher publishes copy entries while the caller is busy, then releases ownership',{timeout:10000},async t=>{
  const {dir,put,ctx}=await project(t,{entryPoints:['a.ts','index.html'],outdir:'site',loader:{'.html':'copy'}})
  put('a.ts','console.log(123)')
  put('index.html','before')
  const srv=await ctx.serve({host,port:0,servedir:dir})
  await ctx.watch()
  await assert.rejects(ctx.watch(),/already been enabled/)
  assert.equal((await request(srv,'/site/')).body,'before')
  assert.equal((await request(srv,'/site/a.js')).body,'console.log(123);\n')
  const output=path.join(dir,'site','index.html')
  assert.equal(fs.readFileSync(output,'utf8'),'before')
  put('index.html','after')
  const until=Date.now()+2500
  const state=new Int32Array(new SharedArrayBuffer(4))
  while(Date.now()<until && fs.readFileSync(output,'utf8')!=='after')Atomics.wait(state,0,0,1)
  assert.equal(fs.readFileSync(output,'utf8'),'after')
  assert.equal((await request(srv,'/site/')).body,'after')
  await ctx.dispose()
  await assert.rejects(ctx.rebuild(),/Cannot rebuild/)
})

test('missing static roots and fallback paths stay bound to their configured locations',async t=>{
  const {ctx,put,dir}=await project(t)
  put('other/page','outside')
  put('shell.html','original')
  const srv=await ctx.serve({host,port:0,servedir:'www',fallback:'shell.html'})
  if(process.platform!=='win32'){
    fs.symlinkSync('other',path.join(dir,'www'))
    assert.equal((await request(srv,'/page')).body,'original')
    fs.unlinkSync(path.join(dir,'www'))
  }
  put('www/page','inside')
  assert.equal((await request(srv,'/page')).body,'inside')
  put('next.html','new')
  fs.renameSync(path.join(dir,'next.html'),path.join(dir,'shell.html'))
  assert.equal((await request(srv,'/missing')).body,'new')
  if(process.platform!=='win32'){
    fs.unlinkSync(path.join(dir,'shell.html'))
    fs.symlinkSync('other/page',path.join(dir,'shell.html'))
    assert.equal((await request(srv,'/missing')).status,404)
  }
})

test('an occupied port can be retried after the first listener has closed',async t=>{
  const first=(await project(t)).ctx
  const second=(await project(t)).ctx
  const {port}=await first.serve({host,port:0})
  await assert.rejects(second.serve({host,port}),{code:'EADDRINUSE'})
  await first.dispose()
  const srv=await second.serve({host,port})
  assert.equal((await request(srv,'/')).status,200)
})

test('disk watch startup, errors, recovery and disposal serialize access to the output',async t=>{
  const {ctx,dir,put}=await project(t,{entryPoints:['app.ts'],outfile:'out.js'})
  await assert.rejects(ctx.watch({delay:-1}),/delay/)
  const starting=ctx.watch()
  await assert.rejects(ctx.watch(),/already been enabled/)
  await starting
  await assert.rejects(ctx.rebuild(),e=>e.errors.length===1&&e.warnings.length===0)
  put('app.ts','const x: number=42')
  const first=ctx.rebuild()
  const next=ctx.rebuild()
  const result=await first
  assert.strictEqual(result,await next)
  assert.deepEqual(result,{errors:[],warnings:[],outputFiles:undefined})
  assert.equal(fs.readFileSync(path.join(dir,'out.js'),'utf8'),'const x = 42;\n')
  await ctx.cancel()
  await ctx.dispose()
  const second=(await project(t,{entryPoints:['app.ts'],outfile:'out.js'})).ctx
  const late=second.watch()
  const job=second.rebuild()
  await Promise.all([assert.rejects(late,/Cannot watch/),assert.rejects(job,/Cannot watch|Cannot rebuild/),second.dispose()])
})

test('removing a style import preserves the entry receiver, eval isolation and strict writes',async t=>{
  async function bundle(source){
    const {ctx,put}=await project(t,{entryPoints:['mod.js'],bundle:true,outdir:'out',write:false})
    put('style.css','')
    put('mod.js','import "./style.css";'+source)
    return Function('capture',(await ctx.rebuild()).outputFiles[0].text)
  }
  const values=[]
  const capture='capture(this);capture(eval("this"))'
  ;(await bundle(capture))(v=>values.push(v))
  // A side-effect import alone keeps the CommonJS receiver. Direct eval
  // stays on that same object and cannot see the host global as "this".
  assert.deepEqual(values[0],{})
  assert.notEqual(values[0],globalThis)
  assert.equal(values[1],values[0])
  const moduleValues=[]
  ;(await bundle('export {};'+capture))(v=>moduleValues.push(v))
  assert.deepEqual(moduleValues,[undefined,undefined])
  assert.throws(await bundle('Object.freeze({x:1}).x=2'),TypeError)
  assert.throws(await bundle('rattlebuildUnbound=42'),ReferenceError)
})

test('copy updates always leave a readable version and roll back on a later write error',async t=>{
  const {dir,put}=await project(t)
  const a=path.join(dir,'out','a.txt'),b=path.join(dir,'out','b.txt')
  put('a.txt','first')
  put('b.txt','second')
  put('out/a.txt','original')
  put('out/b.txt','unchanged')
  const io=process.getBuiltinModule('node:fs')
  const rename=io.renameSync
  const reads=[]
  t.mock.method(io,'renameSync',(src,dest)=>{
    if(dest===b && path.basename(src)==='new')throw new Error('simulated failure')
    rename(src,dest)
    reads.push(fs.existsSync(a)?fs.readFileSync(a,'utf8'):null)
  })
  assert.throws(()=>buildSync({absWorkingDir:dir,entryPoints:['a.txt','b.txt'],outdir:'out',loader:{'.txt':'copy'}}),/simulated failure/)
  assert.ok(reads.includes('first'))
  assert.ok(!reads.includes(null))
  assert.equal(fs.readFileSync(a,'utf8'),'original')
  assert.equal(fs.readFileSync(b,'utf8'),'unchanged')
  assert.deepEqual(fs.readdirSync(path.join(dir,'out')).sort(),['a.txt','b.txt'])
})
