// Node-only host I/O. The caller owns the build, cancellation and plugins.
import {stripDirPrefix} from '../index.mjs'
import http from 'node:http'
import https from 'node:https'
import {isIP} from 'node:net'
import {networkInterfaces} from 'node:os'
import {constants, promises as fs} from 'node:fs'
import path from 'node:path'
import {once} from 'node:events'
import {pipeline} from 'node:stream/promises'

const types=new Map(Object.entries({
  '.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.txt':'text/plain; charset=utf-8',
  '.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.json':'application/json','.map':'application/json','.wasm':'application/wasm','.svg':'image/svg+xml',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp',
  '.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.pdf':'application/pdf','.mp4':'video/mp4',
}))
const binary='application/octet-stream'
const slash=s=>s.split(path.sep).join('/')
const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const href=s=>s.split('/').map(encodeURIComponent).join('/')
const inside=(base,file)=>{
  const rel=path.relative(base,file)
  return rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel)
}
const same=(a,b)=>a.dev===b.dev && a.ino===b.ino

function parsePath(url) {
  const raw=url.split('?',1)[0]
  if(!raw.startsWith('/'))return
  let decoded
  try {decoded=decodeURIComponent(raw)} catch {return}
  if(/[\\:\0-\x1f\x7f]/.test(decoded))return
  const parts=decoded.split('/').filter(s=>s && s!=='.')
  if(parts.some(s=>s==='..' || process.platform==='win32' && /[. ]$/.test(s)))return
  return {decoded,key:parts.join('/'),slash:decoded.endsWith('/')}
}

function allowedHost(req,hosts) {
  // Parse the authority directly. Never resolve a Host header through DNS.
  if(req.headersDistinct.host?.length!==1)return false
  const match=/^(?:\[([a-fA-F0-9:.]+)\]|([a-zA-Z0-9.-]+))(?::([0-9]{1,5}))?$/.exec(req.headers.host)
  if(!match || (match[1] && isIP(match[1])!==6) || Number(match[3])>65535)return false
  return hosts.has((match[1]||match[2]).toLowerCase())
}

function allowOrigin(origin,origins) {
  if(!origin)return
  if(origins.includes('*'))return '*'
  if(origins.includes(origin))return origin
  let value
  try {value=new URL(origin)}catch{return}
  if(!['https:','http:'].includes(value.protocol)||value.origin!==origin)return
  for(const item of origins){
    const split=item.indexOf('://*.')
    if(split>0 && origin.startsWith(item.slice(0,split+3)) && origin.endsWith(item.slice(split+4)))return origin
  }
}

function byteRange(header,size) {
  const match=/^bytes=(\d*)-(\d*)$/.exec(header)
  if(!match || !match[1] && !match[2])return
  const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]))
  const end=match[1] && match[2]?Math.min(size-1,Number(match[2])):size-1
  return start>end ? null : {start,end}
}

// Read through a checked handle. Never follow a URL-provided symlink.
// Pin the root across requests and verify it again after opening. Even
// authorized fallback files must not alias the HTTPS credentials.
async function storage(root,fallback,keyfile,certfile) {
  const protectedFiles=[]
  async function credential(file) {
    const handle=await fs.open(file,constants.O_RDONLY|constants.O_NONBLOCK)
    try {
      const stat=await handle.stat({bigint:true})
      if(!stat.isFile())throw new Error('Invalid TLS file')
      protectedFiles.push({name:await fs.realpath(file),stat})
      return await handle.readFile()
    } finally {await handle.close()}
  }
  const tls=keyfile?{key:await credential(keyfile),cert:await credential(certfile)}:undefined
  // Resolve the existing ancestor once. An output directory may be
  // created by the first build, but it cannot later redirect elsewhere.
  async function pin(file) {
    let parent=file
    for(;;) {
      try {
        const real=await fs.realpath(parent)
        return path.resolve(real,path.relative(parent,file))
      }catch(error){
        if(error.code!=='ENOENT'||path.dirname(parent)===parent)throw error
        parent=path.dirname(parent)
      }
    }
  }
  const base=root && await pin(root)
  const page=fallback && await pin(fallback)
  let identity
  async function current() {
    if(base!==await fs.realpath(root))return false
    const info=await fs.stat(base,{bigint:true})
    if(!info.isDirectory() || identity && !same(identity,info))return false
    identity=info
    return true
  }
  if(root){
    try {if(!await current())throw new Error('Expected a directory for servedir')}
    catch(error){if(error.code!=='ENOENT')throw error}
  }
  async function open(key,useFallback=false) {
    if(useFallback?!fallback:!root)return
    let handle
    try {
      if(!useFallback && !await current())return
      const file=useFallback?fallback:path.join(base,key)
      const real=await fs.realpath(file)
      if(useFallback ? real!==page : !inside(base,real) || file!==real)return
      if(protectedFiles.some(f=>f.name===real))return
      const info=await fs.lstat(real,{bigint:true})
      if(protectedFiles.some(f=>same(f.stat,info)))return
      if(info.isDirectory() && !useFallback) {
        const list=await fs.readdir(real,{withFileTypes:true})
        if(!await current() || !same(info,await fs.lstat(real,{bigint:true})) || real!==await fs.realpath(file))return
        const entries=new Map()
        for(const e of list)if((e.isFile()||e.isDirectory()) && !protectedFiles.some(f=>path.join(real,e.name)===f.name))entries.set(e.name,e.isDirectory())
        return {entries}
      }
      if(!info.isFile())return
      handle=await fs.open(real,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      const opened=await handle.stat({bigint:true})
      if(!opened.isFile() || !same(info,opened) || real!==await fs.realpath(file) ||
         !useFallback && !await current())return
      const item={handle,name:real,size:Number(opened.size)}
      handle=undefined
      return item
    } catch {return}
    finally {await handle?.close()}
  }
  return {open,tls}
}

async function listen(server,host,port) {
  // An explicit zero requests an ephemeral port.
  const ports=port===undefined?[8000,8001,8002,8003,8004,8005,8006,8007,8008,8009,0]:[port]
  for(const attempt of ports) {
    try {
      server.listen({host,port:attempt,ipv6Only:host==='::'})
      await once(server,'listening')
      return
    }catch(error) {
      if(error.code!=='EADDRINUSE' || port!==undefined || !attempt)throw error
    }
  }
}

export async function startServe(options,settings,sys,rebuild) {
  const {host='127.0.0.1',port,onRequest,cors}=options
  for(const name of Object.keys(options)){
    if(!['host','port','onRequest','servedir','fallback','cors','keyfile','certfile'].includes(name))
      throw new Error('Invalid option in serve() call: '+JSON.stringify(name))
  }
  if(typeof host!=='string'||!host||!isIP(host)&&!/^[a-zA-Z0-9.-]+$/.test(host))throw new Error('Invalid host')
  if(port!==undefined && (!Number.isInteger(port)||port<0||port>65535))throw new Error('Invalid port')
  if(onRequest!==undefined && typeof onRequest!=='function')throw new Error('Invalid onRequest')
  if(cors!==undefined && (!cors || typeof cors!=='object' || Array.isArray(cors) || Object.keys(cors).some(k=>k!=='origin')))
    throw new Error('Invalid cors options')
  const origins=cors?.origin===undefined?[]:[].concat(cors.origin)
  if(origins.some(v=>typeof v!=='string' || !v || /[\r\n]/.test(v)))throw new Error('Invalid cors origin')
  if(!!options.keyfile!==!!options.certfile)throw new Error('Both keyfile and certfile are required')
  const resolve=key=>{
    const name=options[key]
    if(name===undefined)return
    if(typeof name!=='string'||!name||name.includes('\0'))throw new Error('Invalid '+key)
    return path.resolve(settings.absWorkingDir??process.cwd(),name)
  }
  const root=resolve('servedir')
  const output=settings.outfile?sys.dirname(sys.absolute(settings.outfile)):settings.outdir?sys.absolute(settings.outdir):undefined
  const count=Object.keys(settings.entryPoints??{}).length+Number(!!settings.stdin)
  if(count && !output)throw new Error('Cannot serve '+(count===1?'an entry point':'entry points')+' without an output path')
  if(count && root && !inside(root,output)){
    const pretty=file=>JSON.stringify(sys.relative(file)||'.')
    throw new Error('Output directory '+pretty(output)+' must be contained in serve directory '+pretty(root))
  }
  const {open,tls}=await storage(root,resolve('fallback'),resolve('keyfile'),resolve('certfile'))
  let files=new Map(),closed=false
  const streams=new Set(),allowed=new Set(['localhost'])
  const urlFor=key=>(settings.publicPath??'').replace(/\/$/,'')+'/'+href(key)
  function publish(outputs) {
    if(closed)return
    const next=new Map(),added=[],removed=[],updated=[]
    for(const file of outputs){
      if(!output || !inside(output,file.path))continue
      // Keep the containment check above. A lexical prefix only formats
      // a previously verified output, never authorizes a filesystem read.
      const base=root??output
      const name=slash(stripDirPrefix(file.path,base,path.sep==='\\'?'\\/':'/')??path.relative(base,file.path))
      const old=files.get(name),bytes=Buffer.from(file.contents)
      if(!old)added.push(urlFor(name))
      else if(!old.bytes.equals(bytes))updated.push(urlFor(name))
      next.set(name,{name,bytes,size:bytes.length})
    }
    for(const name of files.keys())if(!next.has(name))removed.push(urlFor(name))
    files=next
    if(added.length || removed.length || updated.length){
      const data=JSON.stringify({added:added.sort(),removed:removed.sort(),updated:updated.sort()})
      for(const res of streams)if(!res.write('event: change\ndata: '+data+'\n\n'))res.destroy()
    }
  }
  async function request(req,res) {
    const start=performance.now()
    const parsed=parsePath(req.url)
    const head=req.method==='HEAD'
    function report(status) {
      if(onRequest)Promise.resolve().then(()=>onRequest({
        remoteAddress:req.socket.remoteAddress??'',method:req.method,path:parsed?.decoded??req.url.split('?',1)[0],
        status,timeInMS:Math.round(performance.now()-start)
      })).catch(()=>{})
    }
    function send(status,body,type='text/plain; charset=utf-8') {
      res.statusCode=status
      res.setHeader('Content-Type',type)
      res.setHeader('Content-Length',Buffer.byteLength(body))
      report(status)
      res.end(head?undefined:body)
    }
    if(!allowedHost(req,allowed))return send(403,'403 - Forbidden')
    if(!parsed)return send(400,'400 - Bad Request')
    const origin=allowOrigin(req.headers.origin,origins)
    if(origin)res.setHeader('Access-Control-Allow-Origin',origin)
    if(req.method!=='GET' && !head)return send(405,'405 - Method Not Allowed')
    if(!head && parsed.decoded==='/esbuild' && req.headers.accept==='text/event-stream'){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'})
      res.write('retry: 500\n\n')
      report(200)
      streams.add(res)
      const timer=setInterval(()=>res.write(':\n\n'),30000)
      res.once('close',()=>{clearInterval(timer);streams.delete(res)})
      return
    }
    res.shouldKeepAlive=false
    try {await rebuild()}catch{return send(503,'503 - Build failed')}
    if(closed || res.destroyed)return
    const {key}=parsed
    const snapshot=files
    const prefix=key?key+'/':''
    let item=snapshot.get(key)??await open(key)
    const entries=item?.entries??new Map()
    if(!item || item.entries)for(const file of snapshot.keys()){
      const suffix=stripDirPrefix(file,key)
      if(!suffix)continue
      const parts=suffix.split('/')
      entries.set(parts[0],parts.length>1)
    }
    const directory=!!item?.entries || entries.size>0 || !key
    if(directory && !parsed.slash){
      res.setHeader('Location','/'+href(prefix))
      return send(302,'302 - Found')
    }
    if(directory) {
      const index=prefix+'index.html'
      item=snapshot.get(index)??await open(index)
    }
    if(!item || item.entries)item=await open('',true)
    if(!item){
      if(!directory)return send(404,'404 - Not Found')
      const links=[...entries.keys()].sort().map(name=>{
        const suffix=entries.get(name)?'/':''
        return '<li><a href="/'+href(prefix+name)+suffix+'">'+escape(name)+suffix+'</a></li>'
      })
      return send(200,'<!doctype html><meta charset="utf-8"><ul>'+links.join('')+'</ul>','text/html; charset=utf-8')
    }
    const {handle,bytes,size,name}=item
    try {
      if(closed||res.destroyed)return
      const range=byteRange(req.headers.range,size)
      if(range===null){
        res.setHeader('Content-Range','bytes */'+size)
        return send(416,'416 - Range Not Satisfiable')
      }
      const start=range?.start??0,end=range?.end??size-1
      const sample=bytes?.subarray(0,512)??Buffer.alloc(Math.min(size,512))
      if(handle && sample.length)await handle.read(sample,0,sample.length,0)
      const mime=types.get(path.extname(name).toLowerCase())??binary
      res.setHeader('Content-Type',mime.startsWith('text/') && sample.includes(0)?binary:mime)
      res.setHeader('Content-Length',end-start+1)
      if(range)res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size)
      res.statusCode=range?206:200
      report(res.statusCode)
      if(head || !size)res.end()
      else if(bytes)res.end(bytes.subarray(start,end+1))
      else await pipeline(handle.createReadStream({autoClose:false,start,end}),res)
    }finally{await handle?.close()}
  }
  const server=(tls?https:http).createServer(tls??{},(req,res)=>{
    request(req,res).catch(()=>res.destroy())
  })
  await listen(server,host,port)
  const address=server.address()
  const wildcard=address.address==='0.0.0.0'||address.address==='::'
  const hosts=wildcard?[...new Set(Object.values(networkInterfaces()).flat().filter(a=>
    a && a.family===address.family && !a.scopeid && !a.address.startsWith('fe80:')).map(a=>a.address))]:[address.address]
  if(!isIP(host))hosts.push(host)
  for(const value of hosts)allowed.add(value.toLowerCase())
  return {result:{hosts,port:address.port},publish,close(){
    closed=true
    for(const res of streams)res.end()
    return new Promise(resolve=>{
      server.close(resolve)
      server.closeAllConnections()
    })
  }}
}
