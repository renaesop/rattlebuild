// Build both distributions from the same host. The full entry preserves
// every API. The optional standalone entry needs only the transform graph.
import {cpSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {brotliCompressSync, constants, gzipSync} from 'node:zlib'
import {minify} from 'terser'

const root=new URL('../',import.meta.url)
const split=process.argv.includes('--split')
const output=new URL(split?'dist/transform/':'dist/browser/',root)
const read=path=>readFileSync(new URL(path,root))
const assets=split
  ? [['dist/script.wasm',read('.tools/transform-script.wasm')],['dist/css.wasm',read('.tools/transform-css.wasm')]]
  : [['dist/rattlebuild.wasm',read('dist/rattlebuild.wasm')]]
for(const [path,wasm] of assets) {
  if(!WebAssembly.validate(wasm)) throw new Error('Invalid '+path)
}

let source=read('index.mjs').toString()
if(split) {
  // Reuse the primary cache for scripts. Keep the asset URL static so
  // bundlers can locate both modules without copying the full compiler.
  const start=source.lastIndexOf('\nexport {\n')
  if(start<0 || !source.includes('./dist/rattlebuild.wasm')) throw new Error('Missing browser entry point')
  source=source.slice(0,start).replace('./dist/rattlebuild.wasm','./dist/script.wasm')+
    '\n'+read('scripts/transform-entry.mjs')
}
async function compact(source) {
  const {code}=await minify(source,{
    module:true,ecma:2022,mangle:true,
    compress:split?{defaults:false,unused:true,side_effects:true,passes:3}:false,
    format:{preserve_annotations:true},
  })
  if(!code) throw new Error('Empty browser entry point')
  return Buffer.from(code+'\n')
}

mkdirSync(new URL('dist/',output),{recursive:true})
const sizes={}
function write(path,bytes) {
  const gzip=gzipSync(bytes,{level:9})
  const br=brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:11}})
  writeFileSync(new URL(path,output),bytes)
  writeFileSync(new URL(path+'.gz',output),gzip)
  writeFileSync(new URL(path+'.br',output),br)
  sizes[path]={raw:bytes.length,gzip:gzip.length,brotli:br.length}
}
const exportsOnly='\nexport {transformAsync as transform,transformNow as transformSync,stopBoth as stop,version,rattlebuildVersion}'
write('index.mjs',await compact(split?source+exportsOnly:source))
if(split) {
  write('lazy.mjs',await compact(source+'\n'+read('scripts/lazy-entry.mjs')))
  for(const path of ['index.mjs','dist/rattlebuild.wasm']) {
    for(const suffix of ['','.gz','.br']) {
      const file=path+suffix
      cpSync(new URL('dist/browser/'+file,root),new URL('full/'+file,output))
    }
  }
}
for(const [path,bytes] of assets) write(path,bytes)
for(const path of ['LICENSE','NOTICE','licenses']) {
  cpSync(new URL(path,root),new URL(path,output),{recursive:true})
}
const js=sizes['index.mjs'],lazy=sizes['lazy.mjs']
const [first,second]=assets.map(([path])=>sizes[path])
function total(...files) {
  return Object.fromEntries(Object.keys(js).map(k=>[k,files.reduce((sum,file)=>sum+file[k],0)]))
}
if(split) {
  sizes.script=total(js,first)
  sizes.css=total(js,second)
  sizes.both=total(js,first,second)
  sizes.lazyScript=total(lazy,first)
  sizes.lazyCSS=total(lazy,second)
} else sizes.total=total(js,first)
console.log('Browser payload in bytes by HTTP content encoding ('+output.pathname+')')
console.table(sizes)
